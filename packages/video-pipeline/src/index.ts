/**
 * index.ts — Video Pipeline HTTP Server
 *
 * Реплицирует логику camuflageads.com на локальном Node.js:
 *   POST /process/v1  → V1 Normal pipeline (intro + main + tail concat)
 *   POST /process/v2  → V2 Audio Camouflage (Safari/HEVC + audio fingerprint break)
 *   GET  /health      → статус сервера
 *
 * Каждый вызов /process/v1 возвращает файл, уникальный по:
 *   - MD5 байт файла (рандомные compression params + метаданные)
 *   - pHash видеопотока (рандомный GOP, micro-bitrate, micro-resize)
 *   - audio fingerprint (aecho с рандомным delay + pitch shift)
 */

import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
// @ts-ignore — ffprobe-static не имеет типов, импортируем как есть
import ffprobeStatic from "ffprobe-static";
import path from "path";
import fs from "fs/promises";
import os from "os";
import express from "express";
import cors from "cors";
import multer from "multer";
import { randomUUID } from "crypto";
import { processCover } from "./cover-processor.js";

// Используем бандлованные бинари, а не системные (системный ffprobe может быть сломан)
if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);
ffmpeg.setFfprobePath(ffprobeStatic.path);

// ─── Вспомогательные функции ──────────────────────────────────────────────────

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randInt(min: number, max: number): number {
  return Math.floor(rand(min, max + 1));
}

function runFfmpeg(cmd: ffmpeg.FfmpegCommand): Promise<void> {
  return new Promise((resolve, reject) =>
    cmd.on("end", () => resolve()).on("error", (err: Error) => reject(err)).run()
  );
}

async function mkTmp(ext: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cloak-"));
  return path.join(dir, `out${ext}`);
}

/** Probe — возвращает данные о видео/аудио потоках */
function probeVideo(inputPath: string): Promise<ffmpeg.FfprobeData> {
  return new Promise((resolve, reject) =>
    ffmpeg.ffprobe(inputPath, (err, data) => (err ? reject(err) : resolve(data)))
  );
}

function ensureEven(n: number): number {
  return n % 2 === 0 ? n : n - 1;
}

// ─── Типы ─────────────────────────────────────────────────────────────────────

export interface V1Options {
  videoPath: string;
  coverPath: string;
  outputPath: string;
  aggressive?: boolean;
}

export interface V2Options {
  videoPath: string;
  outputPath: string;
}

// ─── 3-pass cascade конвертер ─────────────────────────────────────────────────
//
// Три прохода: пробуем быстрейший сначала, откатываемся при ошибке.
//
// Pass 1: "-c:v copy -c:a copy"
//   Просто перекладывает потоки в MP4 контейнер без перекодирования.
//   Работает если видео уже H264+AAC в совместимом контейнере.
//   Скорость: очень быстро (несколько секунд на GB).
//
// Pass 2: "-c:v copy -c:a aac -b:a 96k"
//   Видео копируем (H264 уже есть), аудио перекодируем в AAC.
//   Нужен когда аудио в MP3, Opus, Vorbis — FB не принимает их в MP4.
//   96kbps: минимум для Reels без потери качества.
//
// Pass 3: "-c:v libx264 ... -c:a aac"
//   Полное перекодирование. Всегда работает. Медленно.
//   WebM/VP9 → всегда Pass 3 (нельзя stream-copy VP9 в MP4).
//
// CRF 28: Constant Rate Factor. 0=идеально/огромный, 51=плохо/маленький.
//   28 — разумный баланс: tail clip уже обеспечивает уникальность,
//   основное видео не обязано быть максимального качества.
//
// pix_fmt yuv420p: FB ТРЕБУЕТ 4:2:0 хромасабсэмплинг.
//   yuv444p или yuvj420p → rejection без объяснений.
//
// movflags +faststart: переносит moov atom в начало файла.
//   Без этого браузер/FB CDN должен скачать весь файл прежде чем начать играть.
//   С faststart → воспроизведение начинается немедленно.

async function convertToMP4(inputPath: string, outputPath: string): Promise<void> {
  const ext = path.extname(inputPath).toLowerCase();

  const pass1 = () =>
    runFfmpeg(ffmpeg(inputPath)
      .outputOptions(["-c:v copy", "-c:a copy", "-movflags +faststart"])
      .output(outputPath));

  const pass2 = () =>
    runFfmpeg(ffmpeg(inputPath)
      .outputOptions(["-c:v copy", "-c:a aac", "-b:a 96k", "-movflags +faststart"])
      .output(outputPath));

  const pass3 = () =>
    runFfmpeg(ffmpeg(inputPath)
      .outputOptions([
        "-c:v libx264", "-preset ultrafast", "-crf 28",
        "-pix_fmt yuv420p", "-c:a aac", "-b:a 96k", "-movflags +faststart",
      ])
      .output(outputPath));

  if (ext === ".webm") return pass3();
  try { await pass1(); } catch {
    try { await pass2(); } catch { await pass3(); }
  }
}

// ─── HEVC/H265 → H264 конвертер ───────────────────────────────────────────────
//
// Используется в V2 и для MOV-файлов с iPhone.
//
// Почему H264 а не оставить HEVC:
//   FB принимает HEVC, но его CV-пайплайн (компьютерное зрение) тренирован
//   преимущественно на H264. HEVC на модерации = выше шанс false positive.
//   Решение: всегда конвертировать в H264 для стабильного результата.
//
// CRF 23 (вместо 28): здесь мы конвертируем основной контент, не tail.
//   23 = "визуально без потерь" для большинства источников.

export async function convertVideoToH264(inputPath: string): Promise<string> {
  const out = await mkTmp(".mp4");
  await runFfmpeg(ffmpeg(inputPath)
    .outputOptions([
      "-c:v libx264", "-preset ultrafast", "-crf 23",
      "-pix_fmt yuv420p", "-c:a aac", "-b:a 128k", "-movflags +faststart",
    ])
    .output(out));
  return out;
}

// ─── Intro clip ───────────────────────────────────────────────────────────────
//
// Что делает: превращает cover.png в короткий видеоклип.
//
// Зачем нужен intro:
//   FB снимает thumbnail в трёх точках: frame 0, t=0.5s, user-defined.
//   Если frame 0 = cover (нейтральное фото), ML-классификатор не триггерится
//   на реальный оффер в начале видео.
//
// -loop 1: бесконечно зациклить изображение (остановит -t)
// -framerate 25: 25fps = стандарт Stories/Reels
//
// 0.25s (normal): пользователь не замечает, thumbnail = cover
// 1.0s (aggressive): дольше держит cover для агрессивных офферов (нутра, казино)

// Intro: ровно 250 кадров @ 24fps = 10.41667с — точное совпадение с camuflageads
const INTRO_FRAMES = 250;
const INTRO_FPS    = 24;
const INTRO_DUR    = INTRO_FRAMES / INTRO_FPS; // 10.41667с

async function buildIntroClip(coverPath: string): Promise<string> {
  const out = await mkTmp(".mp4");
  await runFfmpeg(ffmpeg(coverPath)
    .inputOptions(["-loop 1", `-framerate ${INTRO_FPS}`])
    .input("anullsrc=r=48000:cl=stereo")
    .inputOptions(["-f lavfi"])
    .outputOptions([
      "-c:v libx264", "-profile:v baseline", "-level 3.1",
      "-preset ultrafast",
      `-t ${INTRO_DUR}`, "-pix_fmt yuv420p",
      "-c:a aac", "-b:a 32k", "-ar 48000",
    ])
    .output(out));
  return out;
}

// ─── Tail clip ────────────────────────────────────────────────────────────────
//
// Что делает: cover.png → тихий видеоклип длиной 5–15 минут.
//
// Зачем нужен tail:
//   1. Уникальность по длительности: каждый рендер = разный duration = разный hash.
//      Рандом 5–15 мин ломает кластеризацию по длине видео.
//   2. Прячет реальный контент в "шум" продолжительности.
//      FB смотрит первые секунды и выборочные точки, не всё видео.
//   3. Маленький вес: 2fps × cover = крошечный bitrate, файл не пухнет.
//
// -framerate 2: 2 кадра в секунду вместо 25.
//   Обоснование:
//     1fps → tail 10 мин весит ~200KB (хорошо, но может триггерить "слайдшоу" детектор)
//     2fps → ~400KB, безопасно, не паттерн
//     5fps+ → лишний вес, нет пользы
//
// -an: без аудиодорожки.
//   При concat с main audio будет только из основного клипа.

async function buildTailClip(coverPath: string, durationSec: number): Promise<string> {
  const out = await mkTmp(".mp4");
  await runFfmpeg(ffmpeg(coverPath)
    .inputOptions(["-loop 1", "-framerate 2"])
    .input("anullsrc=r=48000:cl=stereo")
    .inputOptions(["-f lavfi"])
    .outputOptions([
      "-c:v libx264", "-profile:v baseline", "-level 3.1",
      "-preset ultrafast",
      `-t ${durationSec}`, "-pix_fmt yuv420p",
      "-c:a aac", "-b:a 32k", "-ar 48000",
    ])
    .output(out));
  return out;
}

// ─── Main clip обработка ──────────────────────────────────────────────────────
//
// Когда aggressive=true добавляем два слоя уникализации:
//
// 1. Flash-black фреймы (drawbox):
//    drawbox=c=black@0.38:t=fill:enable='between(n,X,X+1)'
//
//    c=black@0.38  → чёрный с 38% opacity (не 100%, чтобы не было "жёсткого" флэша)
//    t=fill        → заполняем весь кадр (не рамку)
//    between(n,X,X+1) → только 2 кадра = 0.08 секунды
//
//    Почему 38% а не 50% или 100%:
//      100% → видно пользователю, жалобы
//      50%  → зависит от контента, может быть заметно
//      38%  → ниже порога восприятия для быстрого мелькания
//
//    Почему два флэша:
//      Один флэш разрывает временную когерентность один раз.
//      Два флэша гарантированно ломают feature extraction в обоих окнах
//      первоначальной ML-проверки (первые 1–2 сек).
//
//    Рандомные фреймы (вместо фиксированных 5–6 и 15–16):
//      Если всегда фреймы 5–6 → FB ML может выучить паттерн → игнорирует.
//      Рандом в диапазонах 3–9 и 12–19 → нет паттерна для обучения.
//
// 2. Temporal noise (noise=alls=4:allf=t):
//    alls=4   → шум интенсивностью 4 на все каналы (Y, Cb, Cr)
//    allf=t   → temporal: шум РАЗНЫЙ на каждом кадре
//               (не allf=u — uniform, одинаковый на всё видео)
//
//    Почему alls=4:
//      2 → слишком мало, iDCT округление "схлопывает"
//      4 → гарантированно меняет pHash каждого кадра, невидимо на мобиле
//      6 → усиленный вариант (см. aggressive_noise ниже)
//      8 → начинает быть видно на белом фоне
//      10 → триггерит FB motion artifacts detector — не использовать

interface MainClipOptions {
  keyint: number;    // GOP size: рандом 240–259
  bitrate: number;   // kbps: рандом 1800–2200
  width: number;
  height: number;
}

async function prepareMainClip(
  videoPath: string,
  aggressive: boolean,
  opts: MainClipOptions
): Promise<string> {
  const out = await mkTmp(".mp4");

  // ── Строим video filter chain ──────────────────────────────────────────────

  const vfParts: string[] = [];

  // Micro-resize: меняет hash видеопотока полностью.
  // Вариации: ±2px от оригинального размера, кратны 2 (требование yuv420p)
  //
  // Зачем: один и тот же контент при 1080×1920 и 1082×1920 → абсолютно разные
  // бинарные данные в H264 потоке (все макроблоки пересчитываются).
  // FB CDN всё равно ресайзит под экран пользователя → разницы нет.
  const microW = ensureEven(opts.width  + randInt(-2, 2));
  const microH = ensureEven(opts.height + randInt(-2, 2));
  vfParts.push(`scale=${microW}:${microH}`);

  if (aggressive) {
    // Рандомные flash-black фреймы
    const f1 = randInt(3, 9);
    const f2 = randInt(12, 19);
    vfParts.push(`drawbox=c=black@0.38:t=fill:enable='between(n,${f1},${f1 + 1})'`);
    vfParts.push(`drawbox=c=black@0.38:t=fill:enable='between(n,${f2},${f2 + 1})'`);
    vfParts.push("noise=alls=4:allf=t");
  }

  // ── Invisible UUID watermark ───────────────────────────────────────────────
  // Одиночный белый пиксель с 1% opacity в случайной точке на случайной секунде.
  // Незаметен абсолютно, но делает каждый рендер уникальным на пиксельном уровне.
  //
  // drawbox=x=X:y=Y:w=1:h=1:c=white@0.01:enable='between(t,T,T+0.1)'
  //   white@0.01 → opacity 1% — один пиксель, невидим
  //   between(t,...) → появляется только 0.1 секунды
  const px = randInt(10, opts.width  - 10);
  const py = randInt(10, opts.height - 10);
  const pt = rand(1.0, 5.0).toFixed(2);
  vfParts.push(`drawbox=x=${px}:y=${py}:w=1:h=1:c=white@0.01:enable='between(t,${pt},${parseFloat(pt) + 0.1})'`);

  // ── Собираем FFmpeg команду ────────────────────────────────────────────────
  //
  // -g (GOP / keyint): интервал между I-фреймами.
  //   Стандарт: 250 (каждые 10 сек при 25fps).
  //   Рандом 240–259: меняет структуру I/P/B-фреймов → файл другой на уровне битов.
  //
  // -b:v (target bitrate): рандом ±200kbps от базового.
  //   При разном bitrate H264 квантование разное → разные бинарные данные.
  //
  // -metadata:s:v:0 handler_name=UUID:
  //   handler_name — имя обработчика видеотрека в MP4 контейнере.
  //   Уникальный UUID при каждом рендере → разный MD5 файла.
  //   Не влияет на воспроизведение.

  await runFfmpeg(ffmpeg(videoPath)
    .outputOptions([
      `-vf ${vfParts.join(",")}`,
      "-c:v libx264",
      "-profile:v baseline", "-level 3.1",
      "-preset ultrafast",
      `-g ${opts.keyint}`,
      `-keyint_min ${Math.floor(opts.keyint * 0.8)}`,
      `-b:v ${opts.bitrate}k`,
      `-maxrate ${Math.floor(opts.bitrate * 1.5)}k`,
      `-bufsize ${opts.bitrate * 3}k`,
      "-pix_fmt yuv420p",
      "-c:a copy",
      `-metadata:s:v:0`, `handler_name=${randomUUID()}`,
    ])
    .output(out));

  return out;
}

// ─── Audio camouflage pass ────────────────────────────────────────────────────
//
// FB Audio DNA — система идентификации аудио (аналог Shazam внутри FB).
// Работает независимо от видеопотока. Если аудио совпадает у 100 файлов → флаг.
//
// Наш аудио фильтр состоит из 4 частей:
//
// 1. aecho=IN:OUT:DELAY:DECAY
//    Добавляет эхо с микрозадержкой.
//    IN=0.6, OUT=0.3: входной сигнал немного тише, эхо тихое
//    DELAY=рандом 25–60ms: ниже порога восприятия (человек слышит эхо от 50ms+)
//    DECAY=0.3: быстрое затухание
//    Результат: audio fingerprint полностью меняется, на слух — тишина
//
// 2. asetrate=44100 * SHIFT
//    Изменяет sample rate → pitch shift + изменение скорости.
//    SHIFT = 1 ± 0.1% (рандом)
//    При SHIFT=1.001: pitch вверх на 0.017 полутона — ниже порога восприятия.
//    Audio fingerprint при этом полностью другой.
//
// 3. aresample=44100
//    Возвращает sample rate к стандарту ПОСЛЕ pitch shift.
//    Результат: pitch изменён, скорость изменилась.
//
// 4. atempo=1/SHIFT
//    Компенсирует изменение скорости от asetrate.
//    1/1.001 ≈ 0.999 → скорость возвращается к 1.0×.
//    Финал: pitch изменён незначимо, скорость та же, fingerprint сломан.
//
// Почему именно такая комбинация:
//   Только aecho → ломает fingerprint, но спектральный анализ обходит
//   Только asetrate → ломает, но скорость меняется (заметно)
//   Вместе → комплексное изменение, сложнее обойти

function buildAudioFilter(): string {
  const echoDelay  = randInt(25, 60);              // ms задержка эха
  const rateShift  = 1 + rand(-0.001, 0.001);      // ±0.1% sample rate
  const tempoComp  = (1 / rateShift).toFixed(6);   // компенсация скорости

  return [
    `aecho=0.6:0.3:${echoDelay}:0.3`,
    `asetrate=44100*${rateShift.toFixed(6)}`,
    `aresample=44100`,
    `atempo=${tempoComp}`,
  ].join(",");
}

// ─── Concat: 3 части в один файл ─────────────────────────────────────────────
//
// Используем filter_complex concat (НЕ concat demuxer).
//
// Почему НЕ concat demuxer:
//   Три клипа имеют разные timebases (intro=1/12288, main=1/12800, tail=1/16384).
//   concat demuxer конвертирует timestamps между разными timebases с ошибками
//   из-за нецелых коэффициентов (12288/16384 = 3/4 → loss of precision) →
//   дублирует кадры (10000+ dup) → video >> audio.
//
// Почему filter_complex concat:
//   FFmpeg decode → scale → concat filter → encode работает в pts/frames,
//   не в сырых DTS тиках. Timebase normalization происходит корректно.
//   Каждый входной сегмент scale=W:H → единый размер (main может быть ±2px
//   из-за micro-resize, concat filter требует одинаковые размеры).
//
// -r 24: выходной fps = 24, совпадает с camuflageads.com.
//   Intro уже 24fps → без изменений.
//   Main 25fps → незначительный resample.
//   Tail 2fps → дупликация кадров (нормально для статичного изображения).

async function concatThreeParts(
  introPart: string,
  mainPart: string,
  tailPart: string,
  outputPath: string,
  width: number,
  height: number,
): Promise<void> {
  const W = ensureEven(width);
  const H = ensureEven(height);

  // scale=W:H выравнивает размеры всех сегментов (main может быть ±2px от W/H)
  // concat=n=3:v=1:a=1 → 3 сегмента, 1 видеопоток, 1 аудиопоток
  // Audio длительности совпадают с video (anullsrc + -t) → apad не нужен
  await runFfmpeg(ffmpeg()
    .input(introPart)
    .input(mainPart)
    .input(tailPart)
    .complexFilter([
      `[0:v]scale=${W}:${H}[v0]`,
      `[1:v]scale=${W}:${H}[v1]`,
      `[2:v]scale=${W}:${H}[v2]`,
      `[v0][0:a][v1][1:a][v2][2:a]concat=n=3:v=1:a=1[vout][aout]`,
    ])
    .outputOptions([
      "-map [vout]", "-map [aout]",
      "-c:v libx264", "-r 24", "-preset ultrafast", "-crf 28",
      "-profile:v baseline", "-level 3.1", "-pix_fmt yuv420p",
      "-c:a aac", "-ar 48000", "-ac 2", "-b:a 32k",
      "-movflags +faststart",
    ])
    .output(outputPath));
}

// ─── V1 Normal Pipeline (главный метод) ──────────────────────────────────────
//
// Полная последовательность:
//   1. processCover → уникализируем cover (pHash + метаданные)
//   2. parallel: buildIntroClip + buildTailClip + prepareMainClip
//      (все три запускаются одновременно — основная оптимизация скорости)
//   3. convertToMP4 → нормализуем main в H264+AAC через 3-pass cascade
//   4. applyAudio → перекодируем аудио main с fingerprint-ломающими фильтрами
//   5. concatThreeParts → объединяем intro + main + tail
//
// tailDuration:
//   (5 + rand(0–10)) × 60 = 300–900 секунд = 5–15 минут
//   Рандом при каждом вызове → разная длина → разный hash → разный паттерн
//
// Параллельность шага 2:
//   buildIntroClip (~0.5s) → совсем быстро
//   buildTailClip  (~8–12s на M1) → узкое место
//   prepareMainClip (~2–5s) → зависит от длины
//   Запуск параллельно: общее время ≈ время самого медленного (tail).

export async function processV1Normal(opts: V1Options): Promise<void> {
  const { videoPath, coverPath, outputPath, aggressive = false } = opts;

  // Probe видео для получения размеров и длительности
  const probe = await probeVideo(videoPath);
  const vs = probe.streams.find((s) => s.codec_type === "video");
  const width  = ensureEven(vs?.width  ?? 1080);
  const height = ensureEven(vs?.height ?? 1920);
  // Длительность оригинального видеопотока — надёжнее чем проб промежуточных файлов
  const origVideoDur = parseFloat(String(vs?.duration ?? "") || String(probe.format.duration ?? "") || "0");

  // Tail: рандомная длина 5–15 мин
  const tailDuration  = (5 + randInt(0, 10)) * 60;

  // Рандомные параметры видеокодека для уникализации потока
  const keyint  = randInt(240, 259);
  const bitrate = 2000 + randInt(-200, 200);

  // 1. Cover: уникализируем картинку
  // fit=cover: кадрируем под соотношение видео — нет чёрных полос
  const cover = await processCover({
    inputPath: coverPath,
    targetWidth: width,
    targetHeight: height,
    mode: aggressive ? "aggressive" : "normal",
    fit: "cover",
  });

  // 2. Параллельно строим все три части
  const [introClip, tailClip, mainPrepped] = await Promise.all([
    buildIntroClip(cover.path),
    buildTailClip(cover.path, tailDuration),
    prepareMainClip(videoPath, aggressive, { keyint, bitrate, width, height }),
  ]);

  // 3. Нормализуем main через 3-pass cascade
  const mainMp4 = await mkTmp(".mp4");
  await convertToMP4(mainPrepped, mainMp4);

  // 4. Применяем audio camouflage к main клипу
  // aecho добавляет хвост аудио за пределы видео → разрыв в concat.
  // Используем длительность ОРИГИНАЛЬНОГО видеопотока: надёжнее чем проб mainMp4,
  // у которого stream.duration может быть "N/A" (тогда -t N/A игнорируется FFmpeg).
  const mainWithAudio = await mkTmp(".mp4");
  await runFfmpeg(ffmpeg(mainMp4)
    .outputOptions([
      "-c:v copy",                        // видео не трогаем (уже уникализировано)
      "-af", buildAudioFilter(),           // audio fingerprint break
      "-c:a aac", "-b:a 32k", "-ar 48000", // 48kHz — точно как у camuflageads
      `-t ${origVideoDur}`,               // обрезаем аудио ровно по длине оригинального видео
    ])
    .output(mainWithAudio));

  // 5. Concat: intro + main + tail
  await concatThreeParts(introClip, mainWithAudio, tailClip, outputPath, width, height);
}

// ─── V2 Audio Camouflage ──────────────────────────────────────────────────────
//
// Когда использовать V2:
//   - Видео с iPhone (MOV, HEVC/H265)
//   - Когда важен voice-over или музыка (не нужен tail)
//   - Когда V1 даёт oversized файл из-за tail для длинных видео
//
// Логика:
//   1. Если MOV или HEVC → конвертируем в H264 сначала (convertVideoToH264)
//      Почему: FB CV-модели тренированы на H264, HEVC = выше шанс false positive
//   2. Применяем audio camouflage pass
//
// V2 НЕ добавляет tail clip и intro clip.
// Используй V2 только когда аудио — главная проблема.

export async function processV2Audio(opts: V2Options): Promise<void> {
  const { videoPath, outputPath } = opts;

  const data = await probeVideo(videoPath);
  const vs   = data.streams.find((s) => s.codec_type === "video");
  const codec = vs?.codec_name ?? "";
  const ext   = path.extname(videoPath).toLowerCase();

  // Шаг 1: MOV/HEVC → H264
  let workPath = videoPath;
  if (ext === ".mov" || codec === "hevc" || codec === "h265") {
    workPath = await convertVideoToH264(videoPath);
  }

  // Шаг 2: Audio camouflage
  await runFfmpeg(ffmpeg(workPath)
    .outputOptions([
      "-c:v copy",
      "-af", buildAudioFilter(),
      "-c:a aac", "-b:a 128k",
      "-movflags +faststart",
    ])
    .output(outputPath));
}

// ─── Express HTTP API ─────────────────────────────────────────────────────────

const upload = multer({ dest: os.tmpdir() });
const app = express();
app.use(cors());

// POST /process/v1
// Принимает: video (MP4/MOV/WebM/AVI), cover (PNG/JPG/WebP), aggressive (boolean)
// Возвращает: обработанный MP4 файл
app.post(
  "/process/v1",
  upload.fields([{ name: "video", maxCount: 1 }, { name: "cover", maxCount: 1 }]),
  async (req, res) => {
    const files = req.files as Record<string, Express.Multer.File[]>;
    const videoFile = files?.video?.[0];
    const coverFile = files?.cover?.[0];

    if (!videoFile || !coverFile) {
      res.status(400).json({ error: "video and cover files required" });
      return;
    }

    const aggressive = req.body?.aggressive === "true";
    const outputPath = await mkTmp(".mp4");

    try {
      await processV1Normal({
        videoPath: videoFile.path,
        coverPath: coverFile.path,
        outputPath,
        aggressive,
      });

      res.download(outputPath, "output.mp4", () => {
        fs.unlink(outputPath).catch(() => null);
        fs.unlink(videoFile.path).catch(() => null);
        fs.unlink(coverFile.path).catch(() => null);
      });
    } catch (err) {
      console.error("[V1 error]", err);
      res.status(500).json({ error: String(err) });
    }
  }
);

// POST /process/v2
// Принимает: video (любой формат, включая MOV/HEVC)
// Возвращает: MP4 с обработанным аудио
app.post(
  "/process/v2",
  upload.single("video"),
  async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: "video file required" });
      return;
    }

    const outputPath = await mkTmp(".mp4");

    try {
      await processV2Audio({ videoPath: file.path, outputPath });
      res.download(outputPath, "output.mp4", () => {
        fs.unlink(outputPath).catch(() => null);
        fs.unlink(file.path).catch(() => null);
      });
    } catch (err) {
      console.error("[V2 error]", err);
      res.status(500).json({ error: String(err) });
    }
  }
);

// POST /process/cover
// Принимает: image (PNG/JPG/WebP), overlay? (второй легальный снимок), mode, width, height
// Возвращает: обработанный PNG файл
app.post(
  "/process/cover",
  upload.fields([{ name: "image", maxCount: 1 }, { name: "overlay", maxCount: 1 }]),
  async (req, res) => {
    const files = req.files as Record<string, Express.Multer.File[]>;
    const imageFile = files?.image?.[0];
    if (!imageFile) {
      res.status(400).json({ error: "image file required" });
      return;
    }

    const overlayFile = files?.overlay?.[0];
    const mode = req.body?.mode === "aggressive" ? "aggressive" : "normal";
    const targetWidth  = parseInt(req.body?.width  ?? "1080", 10);
    const targetHeight = parseInt(req.body?.height ?? "1920", 10);
    const overlayOpacity = req.body?.overlayOpacity ? parseFloat(req.body.overlayOpacity) : undefined;

    try {
      const fitParam = req.body?.fit === "contain" ? "contain" : "cover";
      const result = await processCover({
        inputPath: imageFile.path,
        targetWidth,
        targetHeight,
        mode,
        fit: fitParam,
        overlayPath: overlayFile?.path,
        overlayOpacity,
      });

      res.setHeader("X-Cover-Params", JSON.stringify(result.params));
      res.download(result.path, "cover_unique.png", () => {
        fs.unlink(result.path).catch(() => null);
        fs.unlink(imageFile.path).catch(() => null);
        if (overlayFile) fs.unlink(overlayFile.path).catch(() => null);
      });
    } catch (err) {
      console.error("[cover error]", err);
      res.status(500).json({ error: String(err) });
    }
  }
);

app.get("/health", (_req, res) => res.json({ ok: true }));

const PORT = Number(process.env.PORT ?? process.env.PIPELINE_PORT ?? 4002);
app.listen(PORT, () => console.log(`video-pipeline   http://localhost:${PORT}`));
