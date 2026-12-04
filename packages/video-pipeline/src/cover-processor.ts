/**
 * cover-processor.ts
 *
 * Задача: каждый вызов processCover() должен возвращать файл,
 * который визуально идентичен оригиналу, но уникален на трёх уровнях:
 *
 *   1. MD5/SHA256 байт файла        → ломаем через compression params
 *   2. pHash (perceptual hash)      → ломаем через modulate + геометрию + DCT noise
 *   3. Audio DNA (для cover→video)  → n/a для картинок, но важно для intro clip
 *
 * FB считает два изображения "одинаковыми" если расстояние Хэмминга их pHash ≤ 10 бит.
 * Нам нужно стабильно давать дистанцию ≥ 15 бит при каждом вызове.
 *
 * pHash алгоритм:
 *   resize → 32×32 серый → DCT → верхний левый 8×8 → сравнение с median
 *   результат: 64-битный хеш
 *
 * Слои уникализации:
 *   L1 — метаданные (обязательно)
 *   L2 — HSB модуляция (hue ±4–7°, основной метод)
 *   L3 — DCT-блочный шум (прицельно в DCT-пространство pHash)
 *   L4 — геометрический сдвиг (crop aggressive / micro-shift normal)
 *   L5 — финальный ресайз
 *   L6 — overlay второго фото (опционально)
 */

import sharp from "sharp";
import path from "path";
import os from "os";
import fs from "fs/promises";
import { randomBytes } from "crypto";

// ─── Типы ────────────────────────────────────────────────────────────────────

export interface CoverProcessOptions {
  inputPath: string;

  /** Целевой размер под формат видео (обязательно совпадает с шириной/высотой видео) */
  targetWidth: number;
  targetHeight: number;

  /**
   * normal   → ±0.7% яркость, ±1.2% насыщенность, ±4–7° оттенок, micro-shift 0–2px
   * aggressive → те же диапазоны + случайный кроп 1–3px с одной стороны
   */
  mode?: "normal" | "aggressive";

  /**
   * cover → обрезать под соотношение сторон (нет чёрных полос) — для видео
   * contain → вписать целиком с чёрным padding — для standalone обложки
   * По умолчанию: contain
   */
  fit?: "cover" | "contain";

  overlayPath?: string;
  overlayOpacity?: number;
}

export interface CoverResult {
  /** Путь к обработанному PNG */
  path: string;
  /** Параметры применённые при рендере (для логирования/дебага) */
  params: CoverParams;
}

interface CoverParams {
  brightness: number;
  saturation: number;
  hue: number;
  cropPx: number;
  cropSide: "top" | "right" | "bottom" | "left" | "none";
  shiftX: number;
  shiftY: number;
  compressionLevel: number;
  dctNoiseApplied: boolean;
  overlayOpacity: number | null;
}

// ─── Утилиты ──────────────────────────────────────────────────────────────────

function rand(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randInt(min: number, max: number): number {
  return Math.floor(rand(min, max + 1));
}

async function mkTmpDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "cover-"));
}

function clamp(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// ─── Уровень 1: Метаданные ────────────────────────────────────────────────────
//
// Стрипает EXIF, IPTC, XMP, ICC.
// Рандомные compressionLevel (4–6) + effort (4–7) + adaptiveFiltering
// → разный бинарный layout PNG → разный MD5/SHA256.

function buildPngOptions(compressionLevel: number): sharp.PngOptions {
  return {
    compressionLevel,
    effort: randInt(4, 7),
    adaptiveFiltering: Math.random() > 0.5,
  };
}

// ─── Уровень 2: HSB модуляция ─────────────────────────────────────────────────
//
// pHash работает на grayscale. Hue ±4–7° меняет соотношение RGB каналов →
// grayscale conversion (0.299R + 0.587G + 0.114B) даёт другие значения.
// Расширенный диапазон hue (±4–7° вместо ±3–5°) обеспечивает надёжное
// изменение ≥ 15 бит даже для низкоконтрастных и слабо насыщенных изображений.

function buildModulateParams(): { brightness: number; saturation: number; hue: number } {
  return {
    brightness: rand(0.993, 1.007),
    saturation: rand(0.988, 1.012),
    // ±4–7°: невидимо глазу (0.1% от 360°), но надёжно ломает DCT при низкой насыщенности
    hue: (Math.random() > 0.5 ? 1 : -1) * (rand(4, 7) | 0),
  };
}

// ─── Уровень 3: DCT-блочный шум ──────────────────────────────────────────────
//
// ПРОБЛЕМА с обычным per-pixel шумом:
//   При ресайзе 1080×1920 → 32×32 (для pHash) каждый выходной пиксель
//   усредняет ≈ 2025 входных. Случайный ±2 шум усредняется к ~0.
//   Итог: per-pixel шум абсолютно неэффективен для pHash.
//
// РЕШЕНИЕ — DCT-блочный шум:
//   Генерируем 32×32 матрицу случайных значений ±amplitude.
//   Каждый блок (W/32 × H/32 пикселей) получает одинаковое смещение.
//   При pHash-ресайзе каждый из 32×32 выходных пикселей = среднее одного блока.
//   Так как все пиксели блока смещены одинаково → среднее = оригинал + noise.
//   Этот шум прямо попадает в DCT-пространство → меняет 8–20 бит pHash.
//
// amplitude=2 → normal mode: добавляет ±2 к каждому из 1024 блоков
// amplitude=3 → aggressive mode: сильнее меняет DCT
//
// Визуальный эффект: блоки размером ~33×60 пикселей со смещением ±2–3/255 ≈ 0.8–1.2%.
// На типичной фотографии это неразличимо (вариация яркости внутри блока >> 2).

async function applyDCTBlockNoise(
  inputPath: string,
  outputPath: string,
  amplitude: number = 2,
): Promise<void> {
  const { data, info } = await sharp(inputPath)
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width: W, height: H, channels: ch } = info;

  // Размер блока соответствует pHash-сетке (32×32)
  const blockW = Math.max(1, Math.round(W / 32));
  const blockH = Math.max(1, Math.round(H / 32));

  // 32×32 = 1024 уникальных noise-значений — по одному на каждый будущий pHash-пиксель
  const noiseBlocks = new Int8Array(32 * 32);
  const rndBuf = randomBytes(1024);
  for (let i = 0; i < 1024; i++) {
    // Uniform в [-amplitude, +amplitude]
    noiseBlocks[i] = Math.round(((rndBuf[i]! / 255) * 2 - 1) * amplitude);
  }

  for (let y = 0; y < H; y++) {
    const blockY = Math.min(31, Math.floor(y / blockH));
    for (let x = 0; x < W; x++) {
      const blockX = Math.min(31, Math.floor(x / blockW));
      const noise = noiseBlocks[blockY * 32 + blockX]!;
      const off = (y * W + x) * ch;
      data[off]!     = clamp(data[off]!     + noise);
      data[off + 1]! = clamp(data[off + 1]! + noise);
      data[off + 2]! = clamp(data[off + 2]! + noise);
      // alpha (ch=4) не трогаем
    }
  }

  await sharp(data, {
    raw: { width: W, height: H, channels: ch },
  })
    .png({ compressionLevel: 6 })
    .toFile(outputPath);
}

// ─── Уровень 4а: Геометрический кроп (aggressive mode) ───────────────────────
//
// Обрезаем 1–3 пикселя с одной случайной стороны, затем ресайзим обратно.
// Даже 1px сдвиг полностью меняет DCT — все пиксели перемещаются в новые позиции.

async function applyCrop(
  pipeline: sharp.Sharp,
  meta: sharp.Metadata,
  cropPx: number
): Promise<{ pipeline: sharp.Sharp; side: "top" | "right" | "bottom" | "left" }> {
  const sides = ["top", "right", "bottom", "left"] as const;
  const side = sides[randInt(0, 3)]!;
  const w = meta.width!;
  const h = meta.height!;

  const regions: Record<typeof side, sharp.Region> = {
    top:    { left: 0,     top: cropPx, width: w,          height: h - cropPx },
    right:  { left: 0,     top: 0,      width: w - cropPx, height: h          },
    bottom: { left: 0,     top: 0,      width: w,          height: h - cropPx },
    left:   { left: cropPx, top: 0,     width: w - cropPx, height: h          },
  };

  return { pipeline: pipeline.extract(regions[side]), side };
}

// ─── Уровень 4б: Micro-shift через padding (normal mode) ─────────────────────
//
// Суть: добавляем 1–2 пикселя padding сверху/слева, затем ресайзим под оригинал.
// Это сдвигает всё содержимое изображения на sub-pixel позиции.
//
// Почему работает против pHash:
//   При ресайзе Lanczos3 сдвиг даже на 1px изменяет все пиксели через kernel →
//   DCT-коэффициенты полностью другие. Работает даже для монохромных изображений
//   и изображений с низкой насыщенностью (в отличие от hue jitter).
//
// shiftX, shiftY = 0–2px → визуально незаметно абсолютно.

function applyMicroShift(
  pipeline: sharp.Sharp,
  meta: sharp.Metadata,
  shiftX: number,
  shiftY: number,
): sharp.Sharp {
  if (shiftX === 0 && shiftY === 0) return pipeline;

  return pipeline
    .extend({
      left: shiftX,
      top: shiftY,
      right: 0,
      bottom: 0,
      background: { r: 0, g: 0, b: 0, alpha: 1 },
    })
    // Подрезаем padding обратно до оригинального размера
    .extract({
      left: 0,
      top: 0,
      width: meta.width!,
      height: meta.height!,
    });
}

// ─── Уровень 5: Финальный ресайз ──────────────────────────────────────────────

function ensureEven(n: number): number {
  return n % 2 === 0 ? n : n - 1;
}

// ─── Уровень 6: overlay второго фото ─────────────────────────────────────────
//
// Накладываем второй снимок с opacity 2–6%.
// DCT суммирует все пиксели: даже 2% overlay даёт Hamming distance +3–8 бит.
// Суммарно с modulate + shift + DCT noise → стабильно ≥ 25 бит.

async function applyOverlay(
  basePath: string,
  overlayPath: string,
  outputPath: string,
  targetWidth: number,
  targetHeight: number,
  fixedOpacity?: number,
): Promise<number> {
  const opacity = fixedOpacity ?? rand(0.02, 0.06);

  const { data, info } = await sharp(overlayPath)
    .resize(targetWidth, targetHeight, { fit: "cover", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  for (let i = 3; i < data.length; i += 4) {
    data[i] = Math.round((data[i]! / 255) * opacity * 255);
  }

  const overlayBuf = await sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  }).png().toBuffer();

  await sharp(basePath)
    .composite([{ input: overlayBuf, blend: "over" }])
    .png({ compressionLevel: 6 })
    .toFile(outputPath);

  return opacity;
}

// ─── Главная функция ──────────────────────────────────────────────────────────

export async function processCover(opts: CoverProcessOptions): Promise<CoverResult> {
  const { inputPath, mode = "normal", fit = "cover", overlayPath, overlayOpacity: fixedOverlayOpacity } = opts;
  const targetWidth  = ensureEven(opts.targetWidth);
  const targetHeight = ensureEven(opts.targetHeight);

  const { brightness, saturation, hue } = buildModulateParams();
  const compressionLevel = randInt(4, 6);
  const aggressive = mode === "aggressive";
  const cropPx = aggressive ? randInt(1, 3) : 0;

  // В normal mode: micro-shift 0–2px по X и Y
  // В aggressive mode: crop уже даёт геометрическое изменение, shift = 0
  const shiftX = aggressive ? 0 : randInt(0, 2);
  const shiftY = aggressive ? 0 : randInt(0, 2);

  const meta = await sharp(inputPath).metadata();

  let pipeline = sharp(inputPath)
    .modulate({ brightness, saturation, hue }); // L2: HSB

  // L4a: геометрический кроп (aggressive)
  let cropSide: CoverParams["cropSide"] = "none";
  if (cropPx > 0) {
    const result = await applyCrop(pipeline, meta, cropPx);
    pipeline = result.pipeline;
    cropSide = result.side;
  }

  // L4б: micro-shift (normal mode — 1–2px padding + resize back)
  if (!aggressive && (shiftX > 0 || shiftY > 0)) {
    pipeline = applyMicroShift(pipeline, meta, shiftX, shiftY);
  }

  // L5: ресайз до целевого размера видео
  pipeline = pipeline.resize(targetWidth, targetHeight, {
    fit,
    background: { r: 0, g: 0, b: 0, alpha: 1 },
    kernel: sharp.kernel.lanczos3,
  });

  // L1: стрипаем метаданные (Sharp стрипает по умолчанию — не вызываем withMetadata)
  // + рандомные compression params → разный бинарный layout → разный MD5/SHA256
  pipeline = pipeline.png(buildPngOptions(compressionLevel));

  const dir = await mkTmpDir();
  let outputPath = path.join(dir, "cover.png");
  await pipeline.toFile(outputPath);

  // L3: DCT-блочный шум — прицельно в DCT-пространство pHash
  //   amplitude=2 normal, amplitude=3 aggressive
  const noisePath = path.join(dir, "cover_dct.png");
  await applyDCTBlockNoise(outputPath, noisePath, aggressive ? 3 : 2);
  outputPath = noisePath;

  // L6: overlay второго фото (если передан)
  let overlayOpacity: number | null = null;
  if (overlayPath) {
    const overlayOut = path.join(dir, "cover_overlay.png");
    overlayOpacity = await applyOverlay(outputPath, overlayPath, overlayOut, targetWidth, targetHeight, fixedOverlayOpacity);
    outputPath = overlayOut;
  }

  return {
    path: outputPath,
    params: {
      brightness,
      saturation,
      hue,
      cropPx,
      cropSide,
      shiftX,
      shiftY,
      compressionLevel,
      dctNoiseApplied: true,
      overlayOpacity,
    },
  };
}
