/**
 * FFmpeg wrapper — mirrors the 3-pass cascade from ffmpegVideoConvert-CbpE2WIn.js.
 * Uses fluent-ffmpeg (Node.js) instead of FFmpeg WASM.
 *
 * Уникализация видеопотока:
 *   - Рандомный GOP size (keyint 240–259): меняет структуру I/P/B-фреймов
 *   - Рандомный handler_name UUID: меняет MP4 контейнер → разный MD5
 *   - Вариативный CRF (28–32 для tail): разный bitrate → разные бинарные данные
 *
 * Почему это важно: FB детектирует дубли не только по pHash видеокадров,
 * но и по структуре битового потока. Рандомные GOP + metadata меняют файл
 * на уровне байт при каждом рендере.
 */
import ffmpeg from "fluent-ffmpeg";
import ffmpegPath from "ffmpeg-static";
import path from "path";
import fs from "fs/promises";
import os from "os";
import { randomUUID } from "crypto";

if (ffmpegPath) ffmpeg.setFfmpegPath(ffmpegPath);

export interface ConvertOptions {
  inputPath: string;
  outputPath: string;
  onProgress?: (percent: number) => void;
}

// ─── Утилиты ──────────────────────────────────────────────────────────────────

function randInt(min: number, max: number): number {
  return Math.floor(min + Math.random() * (max - min + 1));
}

/**
 * Генерирует рандомные параметры кодека для уникализации видеопотока.
 *
 * keyint (GOP size): 240–259
 *   Стандарт = 250. Вариация ±10 → разная структура I/P/B-фреймов → файл
 *   отличается на бинарном уровне даже при одинаковом контенте.
 *
 * crf: 28–32 для tail/convert-only, 23–26 для main
 *   Разный CRF → разное квантование → разные бинарные данные.
 *
 * handler_name UUID: уникальный ID MP4 video track
 *   Меняет moov atom в контейнере → разный MD5 файла, не влияет на воспроизведение.
 */
function buildUniqueVideoParams(crf: number = 28): {
  keyint: number;
  keyintMin: number;
  crf: number;
  handlerUUID: string;
} {
  const keyint = randInt(240, 259);
  return {
    keyint,
    keyintMin: Math.floor(keyint * 0.8),
    crf,
    handlerUUID: randomUUID(),
  };
}

/**
 * 3-pass cascade: tries fastest first, falls back to full re-encode.
 * Mirrors the original logic exactly.
 */
export async function convertToMP4(opts: ConvertOptions): Promise<void> {
  const { inputPath, outputPath, onProgress } = opts;
  const ext = path.extname(inputPath).toLowerCase();

  // WebM always goes straight to pass 3
  if (ext === ".webm") {
    return pass3(inputPath, outputPath, onProgress);
  }

  try {
    await pass1(inputPath, outputPath, onProgress);
  } catch {
    try {
      await pass2(inputPath, outputPath, onProgress);
    } catch {
      await pass3(inputPath, outputPath, onProgress);
    }
  }
}

/** Pass 1 — Ultra-fast remux (copy both streams) */
function pass1(input: string, output: string, onProgress?: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .outputOptions(["-c:v copy", "-c:a copy", "-movflags +faststart"])
      .output(output)
      .on("progress", ({ percent }) => onProgress?.(percent ?? 0))
      .on("end", () => resolve())
      .on("error", (err: Error) => reject(err))
      .run();
  });
}

/** Pass 2 — Copy video, re-encode audio to AAC 96k */
function pass2(input: string, output: string, onProgress?: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .outputOptions(["-c:v copy", "-c:a aac", "-b:a 96k", "-movflags +faststart"])
      .output(output)
      .on("progress", ({ percent }) => onProgress?.(percent ?? 0))
      .on("end", () => resolve())
      .on("error", (err: Error) => reject(err))
      .run();
  });
}

/**
 * Pass 3 — Full re-encode with libx264.
 * Добавлена уникализация: рандомный GOP, UUID handler_name, вариативный CRF.
 *
 * keyint 240–259: каждый рендер даёт другую I/P/B структуру → разный битпоток.
 * handler_name UUID: меняет MP4 контейнер → разный MD5.
 * CRF из переданного значения (default 28): для tail/main разный уровень качества.
 */
function pass3(input: string, output: string, onProgress?: (p: number) => void): Promise<void> {
  const { keyint, keyintMin, crf, handlerUUID } = buildUniqueVideoParams(28);

  return new Promise((resolve, reject) => {
    ffmpeg(input)
      .outputOptions([
        "-c:v libx264",
        "-preset ultrafast",
        `-crf ${crf}`,
        `-g ${keyint}`,
        `-keyint_min ${keyintMin}`,
        "-pix_fmt yuv420p",
        "-c:a aac",
        "-b:a 96k",
        "-movflags +faststart",
        "-metadata:s:v:0", `handler_name=${handlerUUID}`,
      ])
      .output(output)
      .on("progress", ({ percent }) => onProgress?.(percent ?? 0))
      .on("end", () => resolve())
      .on("error", (err: Error) => reject(err))
      .run();
  });
}

/**
 * Build a silent tail clip from a still image (cover photo).
 *
 * Уникализация tail:
 *   - Рандомный GOP (keyint 240–259)
 *   - Вариативный CRF (28–32): разный bitrate → разный контейнер
 *   - UUID handler_name: разный MD5
 *
 * Почему CRF 28–32 (не всегда 28):
 *   Tail — статичный loop, качество не критично.
 *   Разный CRF при каждом рендере меняет квантование → разный bitstream.
 */
export async function buildTailClip(opts: {
  coverPath: string;
  durationSec: number; // 300–900 (5–15 min random)
  fps?: number;
  outputPath?: string;
}): Promise<string> {
  const { coverPath, durationSec, fps = 2, outputPath } = opts;
  const dest = outputPath ?? path.join(os.tmpdir(), `tail_${Date.now()}.mp4`);

  const { keyint, keyintMin, handlerUUID } = buildUniqueVideoParams();
  // CRF 28–32 для tail — разный при каждом рендере
  const tailCrf = randInt(28, 32);

  await new Promise<void>((resolve, reject) => {
    ffmpeg(coverPath)
      .inputOptions(["-loop 1", `-framerate ${fps}`])
      .outputOptions([
        "-c:v libx264",
        "-preset ultrafast",
        `-crf ${tailCrf}`,
        `-g ${keyint}`,
        `-keyint_min ${keyintMin}`,
        `-t ${durationSec}`,
        "-pix_fmt yuv420p",
        "-an",
        "-metadata:s:v:0", `handler_name=${handlerUUID}`,
      ])
      .output(dest)
      .on("end", () => resolve())
      .on("error", (err: Error) => reject(err))
      .run();
  });

  return dest;
}

/** Probe basic metadata (mirrors inspectSource) */
export function probeVideo(inputPath: string): Promise<ffmpeg.FfprobeData> {
  return new Promise((resolve, reject) =>
    ffmpeg.ffprobe(inputPath, (err, data) => (err ? reject(err) : resolve(data)))
  );
}

/** Create temp file path */
export async function tmpFile(ext: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cloak-"));
  return path.join(dir, `out${ext}`);
}
