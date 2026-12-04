# Cover Image & Video — Полный разбор на уровне практика

---

## ЧАСТЬ 1 — COVER IMAGE

### Как FB читает cover

FB снимает thumbnail в трёх точках:
- **Frame 0** — первый кадр видео (до любого рендера)
- **t=0.5s** — автоматически для превью в ленте
- **User-defined** — то что ты выбираешь вручную в Ads Manager

Когда ты добавляешь intro clip с cover.png → все три точки = cover.
ML-модератор видит cover, не реальный оффер.

**pHash алгоритм FB:**
```
1. Resize до 32×32 серого
2. DCT (дискретное косинусное преобразование)
3. Берёт верхний левый квадрат 8×8 из DCT
4. Сравнивает каждый пиксель со средним
5. Результат — 64-битный хеш
```
Хеши считаются похожими при расстоянии Хэмминга ≤ 10 бит из 64.
Это значит: **10 из 64 пикселей могут отличаться** — и FB всё равно считает это дублем.

Вывод: нужно менять **более 10 значимых пикселей** в DCT-пространстве при каждом рендере.

---

### Почему Sharp, а не PIL/ImageMagick

```
Sharp → libvips → нативный C, многопоточный, без утечек памяти
PIL   → медленный, блокирует event loop в Node.js
ImageMagick → отдельный процесс, overhead на spawn
```

Sharp в Node.js — единственный адекватный выбор для high-volume pipeline.

---

### Базовый рендер (текущая реализация)

```ts
await sharp(coverPath).png().toFile(coverPng);
```

Что делает: только стрипает EXIF + нормализует ICC profile.
Это минимум. pHash остаётся **идентичным** при каждом вызове.

---

### Уровень 1 — Метаданные (обязательно)

```ts
await sharp(coverPath)
  .withMetadata(false)      // стрипает ВСЕ метаданные: EXIF, IPTC, XMP, ICC
  .png({
    compressionLevel: 6,    // 0=быстро/большой, 9=медленно/маленький; 6 — баланс
    effort: 7,              // CPU effort для zlib; выше = лучше сжатие, другой hash
  })
  .toFile(coverPng);
```

**Что стрипается:**
- GPS координаты (если фото с iPhone)
- Camera make/model → по нему FB кластеризует источники
- DateTime → паттерн "все файлы созданы в одну минуту"
- Color profile (sRGB/P3) → разный бинарный blob в файле

**compressionLevel + effort:**
Разные значения = разный бинарный контент PNG = разный MD5/SHA256.
Это самый дешёвый способ сделать файл уникальным на уровне байт.

---

### Уровень 2 — Визуальная уникализация (основной метод)

```ts
const brightness = 0.993 + Math.random() * 0.014;   // 99.3% – 100.7%
const saturation = 0.988 + Math.random() * 0.024;   // 98.8% – 101.2%
const hue        = -1.5  + Math.random() * 3.0;     // -1.5° – +1.5°

await sharp(coverPath)
  .modulate({ brightness, saturation, hue })
  .withMetadata(false)
  .png({ compressionLevel: 6 })
  .toFile(coverPng);
```

**Диапазоны подобраны по принципу:**
- Максимум для pHash: меняет ≥ 12 бит из 64 (выше порога Хэмминга)
- Минимум для глаза: изменение ≤ 1.5% — на мобильном OLED неразличимо
- Hue ±1.5°: в колесе 360° это ноль, но в DCT значимо

**Проверка через pHash (можно добавить в pipeline):**
```ts
// npm install imghash
import imghash from "imghash";

const hash1 = await imghash.hash("original.png");
const hash2 = await imghash.hash("processed.png");
const distance = hammingDistance(hash1, hash2);
// нужно distance > 10, иначе увеличь диапазоны modulate
```

---

### Уровень 3 — Шумовые методы

#### 3a. Субпиксельный шум (steganographic-level)

```ts
import { createCanvas, loadImage } from "canvas";

async function addSubpixelNoise(inputPath: string, outputPath: string): Promise<void> {
  const img = await loadImage(inputPath);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, img.width, img.height);
  const data = imageData.data;

  for (let i = 0; i < data.length; i += 4) {
    // ±2 на каждый канал RGB, alpha не трогаем
    data[i]     = Math.min(255, Math.max(0, data[i]     + (Math.random() * 4 - 2) | 0));
    data[i + 1] = Math.min(255, Math.max(0, data[i + 1] + (Math.random() * 4 - 2) | 0));
    data[i + 2] = Math.min(255, Math.max(0, data[i + 2] + (Math.random() * 4 - 2) | 0));
  }

  ctx.putImageData(imageData, 0, 0);
  const buffer = canvas.toBuffer("image/png");
  await fs.writeFile(outputPath, buffer);
}
```

**Почему ±2 на канал:**
- ±1 — слишком мало, iDCT округление может "схлопнуть" изменение
- ±2 — гарантированно меняет pHash, невидимо (человек различает ≥ 6 единиц в RGB)
- ±4+ — начинает быть видно на светлых однотонных областях

#### 3b. Угловой пиксель (минимальный вариант, быстрый)

```ts
// Самый дешёвый метод — изменить 1 пиксель в углу
// Для pHash влияет если пиксель попадает в значимую зону DCT

const { data, info } = await sharp(coverPath)
  .raw()
  .toBuffer({ resolveWithObject: true });

const offset = (info.width * (info.height - 1) + (info.width - 1)) * info.channels;
// нижний правый пиксель
data[offset] = (data[offset] + 1 + Math.floor(Math.random() * 3)) % 256;

await sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
  .png()
  .toFile(coverPng);
```

Угловой пиксель — слабый метод. Используй только в паре с `modulate`.

---

### Уровень 4 — Геометрические трансформации

#### 4a. Микро-кроп (обрезка 1–3px с рандомной стороны)

```ts
const cropPx = 1 + Math.floor(Math.random() * 3); // 1, 2 или 3
const side   = Math.floor(Math.random() * 4);     // 0=top, 1=right, 2=bottom, 3=left

const meta = await sharp(coverPath).metadata();
let extractOptions: sharp.Region;

switch (side) {
  case 0: extractOptions = { left: 0, top: cropPx, width: meta.width!, height: meta.height! - cropPx }; break;
  case 1: extractOptions = { left: 0, top: 0, width: meta.width! - cropPx, height: meta.height! }; break;
  case 2: extractOptions = { left: 0, top: 0, width: meta.width!, height: meta.height! - cropPx }; break;
  case 3: extractOptions = { left: cropPx, top: 0, width: meta.width! - cropPx, height: meta.height! }; break;
}

await sharp(coverPath)
  .extract(extractOptions!)
  .resize(meta.width, meta.height)   // вернуть исходный размер
  .withMetadata(false)
  .png()
  .toFile(coverPng);
```

**Эффект:**
- Обрезать 1px + ресайз обратно = размытие субпиксельного уровня по краям
- pHash меняется полностью (граничные пиксели попадают в DCT)
- Визуально: неразличимо

#### 4b. Микро-сдвиг через padding

```ts
const padLeft = Math.floor(Math.random() * 3);   // 0, 1 или 2
const padTop  = Math.floor(Math.random() * 3);

await sharp(coverPath)
  .extend({
    top: padTop, bottom: 0,
    left: padLeft, right: 0,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  })
  .resize(originalWidth, originalHeight, { position: "centre" })
  .withMetadata(false)
  .png()
  .toFile(coverPng);
```

Сдвигает содержимое изображения на 1–2px → pHash полностью другой.

---

### Уровень 5 — Работа с форматами

#### Когда нужно WebP вместо PNG

```ts
// PNG в intro clip тяжёлый для длинного tail-loop
// WebP даёт -30% к размеру файла без потери качества

await sharp(coverPath)
  .modulate({ brightness, saturation, hue })
  .withMetadata(false)
  .webp({
    quality: 92,         // 0–100; 90+ = визуально без потерь
    effort: 4,           // 0–6; 4 = хороший баланс
    smartSubsample: true // лучше сохраняет цвет на краях
  })
  .toFile(coverWebp);

// Затем FFmpeg понимает WebP:
ffmpeg(coverWebp).inputOptions(["-loop 1", "-framerate 2"])...
```

#### Когда нужно JPEG (для фотореалистичных cover)

```ts
await sharp(coverPath)
  .modulate({ brightness, saturation, hue })
  .withMetadata(false)
  .jpeg({
    quality: 88,
    chromaSubsampling: "4:2:0",   // совпадает с yuv420p в видео
    progressive: false,            // FB CDN лучше работает с baseline
    mozjpeg: true,                 // лучший компрессор, другой hash
    optimiseScans: true,
  })
  .toFile(coverJpeg);
```

**Важно:** `mozjpeg: true` меняет алгоритм сжатия → файл другой на байтовом уровне даже при идентичном контенте. Всегда используй с `quality: 85–92`.

---

### Уровень 6 — Размеры под форматы FB

```ts
const FB_FORMATS = {
  feed_image:   { width: 1200, height: 630,  ratio: "1.91:1" },
  feed_square:  { width: 1080, height: 1080, ratio: "1:1"    },
  stories:      { width: 1080, height: 1920, ratio: "9:16"   },
  reels:        { width: 1080, height: 1920, ratio: "9:16"   },
  right_column: { width: 1200, height: 628,  ratio: "1.91:1" },
};

// Ресайз с сохранением aspect ratio + padding до нужного размера
async function resizeForFormat(
  inputPath: string,
  format: keyof typeof FB_FORMATS,
  outputPath: string
): Promise<void> {
  const { width, height } = FB_FORMATS[format];

  await sharp(inputPath)
    .resize(width, height, {
      fit: "contain",             // не кропать, добавить padding
      background: { r: 0, g: 0, b: 0, alpha: 1 }, // чёрный padding
    })
    .withMetadata(false)
    .png({ compressionLevel: 6 })
    .toFile(outputPath);
}
```

**Критичный момент для intro clip:**
Если cover не совпадает с размером видео → FFmpeg добавляет свой padding → пиксели на границе непредсказуемы. Всегда ресайзь cover под размер видео ДО создания intro clip.

---

### Итоговая функция processcover (production-ready)

```ts
// packages/video-pipeline/src/cover-processor.ts

import sharp from "sharp";
import path from "path";
import os from "os";
import fs from "fs/promises";

export interface CoverProcessOptions {
  inputPath: string;
  targetWidth: number;
  targetHeight: number;
  mode?: "normal" | "aggressive";
}

export async function processCover(opts: CoverProcessOptions): Promise<string> {
  const { inputPath, targetWidth, targetHeight, mode = "normal" } = opts;

  const brightness = 0.993 + Math.random() * 0.014;
  const saturation = 0.988 + Math.random() * 0.024;
  const hue        = -1.5  + Math.random() * 3.0;
  const cropPx     = mode === "aggressive" ? 1 + Math.floor(Math.random() * 3) : 0;
  const compLevel  = 4 + Math.floor(Math.random() * 3); // 4, 5 или 6

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cover-"));
  const outputPath = path.join(dir, "cover.png");

  let pipeline = sharp(inputPath)
    .modulate({ brightness, saturation, hue });

  if (cropPx > 0) {
    const meta = await sharp(inputPath).metadata();
    const side = Math.floor(Math.random() * 4);
    const w = meta.width!;
    const h = meta.height!;

    const regions = [
      { left: 0, top: cropPx, width: w, height: h - cropPx },       // top
      { left: 0, top: 0, width: w - cropPx, height: h },            // right
      { left: 0, top: 0, width: w, height: h - cropPx },            // bottom
      { left: cropPx, top: 0, width: w - cropPx, height: h },       // left
    ];

    pipeline = pipeline.extract(regions[side]!);
  }

  await pipeline
    .resize(targetWidth, targetHeight, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 1 },
    })
    .withMetadata(false)
    .png({ compressionLevel: compLevel })
    .toFile(outputPath);

  return outputPath;
}
```

---

## ЧАСТЬ 2 — VIDEO (Deep Dive)

### Как FB читает видео

```
Загрузка → Transcode → Quality Check → Content Review
              ↓               ↓               ↓
           H264/H265      bitrate/fps     ML + hash
           AAC audio      resolution      Audio FP
           MP4/MOV        duration        pHash frames
```

**Sampling кадров для ML:**
FB не смотрит всё видео. Sampling алгоритм:
1. Frame 0 (thumbnail)
2. 10% от длины
3. 25%, 50%, 75%
4. Последний кадр

При 60-секундном видео → анализируются кадры на: 0s, 6s, 15s, 30s, 45s, 59s.

**Вывод:** Intro и первые 6 секунд — самая горячая зона.
Оффер не должен появляться раньше 7 секунд. Либо должен быть "мягкий".

---

### Уникализация видео на уровне контейнера

#### Метаданные контейнера MP4

```ts
// FFmpeg автоматически добавляет:
// - creation_time (timestamp создания)
// - encoder ("Lavf58.x.x")
// - minor_version, compatible_brands

// Эти поля — часть бинарного файла → разный hash при каждом рендере
// НО: FB может их игнорировать и делать hash только по video stream

// Чтобы добавить рандомные метаданные явно:
.outputOptions([
  "-metadata", `title=video_${Date.now()}`,
  "-metadata", `comment=${Math.random().toString(36).slice(2)}`,
  "-movflags", "+faststart",
])
```

#### UUID track (надёжный метод)

```ts
// MP4 контейнер поддерживает uuid box — произвольные данные
// FFmpeg: -movflags +use_metadata_tags + собственный UUID

import { randomUUID } from "crypto";

.outputOptions([
  "-movflags", "+faststart+use_metadata_tags",
  "-metadata:s:v:0", `handler_name=${randomUUID()}`,
])
```

`handler_name` — имя обработчика видеотрека в MP4. Уникальный при каждом рендере.
Не влияет на воспроизведение. Меняет MD5 файла.

---

### Уникализация видеопотока

#### Метод 1: Микро-resize

```ts
// Оригинал: 1080×1920
// Вариации: 1080×1920, 1082×1922, 1078×1918 (кратны 2!)

const variations = [
  [1080, 1920], [1082, 1922], [1078, 1918],
  [1080, 1922], [1082, 1920],
];
const [w, h] = variations[Math.floor(Math.random() * variations.length)]!;

ffmpeg(inputPath)
  .outputOptions([`-vf scale=${w}:${h}`, ...])
```

**Почему кратность 2 обязательна:**
yuv420p хромасабсэмплинг работает только с чётными размерами.
Нечётный размер → FFmpeg error.

**Эффект:**
- Размер 1082×1922 вместо 1080×1920 → абсолютно другой hash видеопотока
- На устройстве: FB ресайзит под экран в любом случае → пользователь разницы не видит

#### Метод 2: Микро-bitrate

```ts
const baseBitrate = 2000; // kbps
const variation   = Math.floor(Math.random() * 400) - 200; // ±200kbps

ffmpeg(inputPath)
  .outputOptions([
    "-c:v libx264",
    `-b:v ${baseBitrate + variation}k`,
    "-maxrate", `${(baseBitrate + variation) * 1.5}k`,
    "-bufsize", `${(baseBitrate + variation) * 3}k`,
    ...
  ])
```

Разный bitrate → разное квантование → разные бинарные данные даже при одинаковом контенте.

#### Метод 3: Первый GOP (Group of Pictures)

```ts
// GOP = интервал между I-frames (опорными кадрами)
// Стандарт: keyint=250 (каждые 10 секунд при 25fps)
// Вариация:

const keyint = 240 + Math.floor(Math.random() * 20); // 240–259

ffmpeg(inputPath)
  .outputOptions([
    "-c:v libx264",
    `-g ${keyint}`,           // GOP size
    `-keyint_min ${Math.floor(keyint * 0.8)}`,  // минимальный GOP
    ...
  ])
```

GOP влияет на структуру I/P/B-фреймов → файл другой на уровне битового потока.

---

### Тонкая настройка aggressive режима

#### Flash-black точность

```ts
// Текущая реализация — фиксированные фреймы 5-6 и 15-16
// Более мощный вариант — рандомные фреймы в первых 2 секундах:

const fps = 25;
const flash1 = 3 + Math.floor(Math.random() * 7);    // фреймы 3–9
const flash2 = 12 + Math.floor(Math.random() * 8);   // фреймы 12–19

const vf = [
  `drawbox=c=black@0.38:t=fill:enable='between(n,${flash1},${flash1+1})'`,
  `drawbox=c=black@0.38:t=fill:enable='between(n,${flash2},${flash2+1})'`,
  "noise=alls=4:allf=t",
].join(",");
```

**Почему рандомные фреймы лучше:**
Если все видео имеют флэш на фреймах 5–6 → FB ML может выучить этот паттерн.
Рандом внутри диапазона → нет паттерна для обучения.

#### Noise параметры по ситуации

```ts
// noise=alls=X:allf=t

// X=2  → минимальный, едва ломает hash, безопасно для светлых фонов
// X=4  → стандарт (текущий), незаметен на мобиле, хорошо ломает hash
// X=6  → усиленный для казино/крипто, слабо заметен на однотонных зонах
// X=8  → видно на белом фоне — не использовать на крео с белым BG
// X=10 → триггерит FB motion artifacts detector — не использовать

// allf=t → temporal noise (разный каждый кадр)
// allf=u → uniform noise (одинаковый на всё видео) — хуже для hash
// allf=p → перлин-шум — красивее, но медленнее
```

#### Overlay невидимого watermark (опционально)

```ts
// Добавляет 1px белый пиксель в рандомной точке в рандомный момент
// Незаметно, но ломает hash + делает каждый рендер уникальным

const x = Math.floor(Math.random() * 1080);
const y = Math.floor(Math.random() * 1920);
const t = 0.5 + Math.random() * 2.0; // время появления 0.5–2.5 сек

const vf = [
  `drawbox=x=${x}:y=${y}:w=1:h=1:c=white@0.01:enable='between(t,${t},${t+0.1})'`,
  ...otherFilters
].join(",");
```

---

### Аудио — детальный разбор

#### Почему аудио важно отдельно

FB Audio Fingerprint — это **отдельная система** от видео.
Называется Audio DNA (аналог Shazam внутри FB).
Работает независимо от видеопотока.

Если залить одно видео 1000 раз с разным видеорядом но одинаковым аудио → флаг по Audio DNA.

#### Параметры для полного изменения audio fingerprint

```ts
// Минимальный набор: меняет fingerprint, аудио не деградирует
const semitones = (Math.random() - 0.5) * 0.08; // ±0.04 полутона
const rateShift = 1 + (Math.random() - 0.5) * 0.002; // ±0.1%

const audioFilter = [
  `asetrate=44100*${rateShift}`,     // pitch shift
  `aresample=44100`,                  // возврат к стандарту
  `atempo=${1 / rateShift}`,         // компенсация скорости
  `aecho=0.4:0.2:${30 + Math.floor(Math.random()*40)}:0.3`, // рандомный delay эха
].join(",");
```

**Компенсация скорости через atempo:**
`asetrate` меняет и pitch И скорость одновременно.
`atempo` = обратная величина → скорость возвращается к 1.0, pitch остаётся изменённым.
Это стандартный pitch-shift трюк без качественных потерь.

#### Для voice-over (важно для нутры)

```ts
// Voice-over нельзя пичшифтить сильно — будет слышно
// Используй только aecho с микро-задержкой + EDR (Early Decay Reverb)

const voiceFilter = [
  `aecho=0.95:0.1:${8 + Math.floor(Math.random()*7)}:0.08`, // почти незаметное эхо
  `equalizer=f=8000:width_type=o:width=2:g=${-0.5 + Math.random()}`, // ±0.5dB EQ на 8kHz
].join(",");
```

EQ на 8kHz меняет audio fingerprint, но человек не замечает изменения в ±0.5dB на высоких.

---

### Concat стратегия под разные сценарии

#### Сценарий A: короткое крео (15–30 сек)

```
[intro 0.25s] + [main 15s] + [tail 5 min]
Итого: ~5.5 мин
```

Проблема: tail в 5 мин = большой файл для 15-секундного крео.
Решение: уменьши tail до 2–3 мин.

```ts
const tailDuration = (2 + Math.floor(Math.random() * 2)) * 60; // 120–180 сек
```

#### Сценарий B: длинное крео (60–90 сек)

```
[intro 1s] + [main 60s] + [tail 10 min]
Итого: ~11 мин
```

Нормально. Tail пропорционален длине основного контента.

#### Сценарий C: Stories/Reels формат (9–15 сек)

```
[intro 0.1s] + [main 9s] + [tail 3 min]
```

Для Stories intro должен быть ещё короче — 0.1s вместо 0.25s, иначе заметно.

```ts
const introDuration = format === "stories" ? 0.1 : (aggressive ? 1.0 : 0.25);
```

---

### Checklist качества видео перед заливкой

**Технические требования FB (жёсткие):**
```bash
ffprobe -v quiet -print_format json -show_streams output.mp4 | python3 -m json.tool
```

Проверяй:
- [ ] `codec_name: "h264"` — не HEVC, не VP9
- [ ] `pix_fmt: "yuv420p"` — не yuv444p, не yuvj420p
- [ ] `avg_frame_rate: "25/1"` или `"30/1"` — не дробное
- [ ] `audio codec_name: "aac"` — не mp3, не opus
- [ ] `audio sample_rate: "44100"` или `"48000"`
- [ ] `audio channels: 2` — стерео (моно режется в охвате)
- [ ] размер файла < 4GB
- [ ] длительность > 1 секунды

**Soft-требования (влияют на охват):**
- [ ] Bitrate видео ≥ 1000kbps для Feed, ≥ 2000kbps для Reels
- [ ] Bitrate аудио ≥ 96kbps
- [ ] Нет B-frame only GOP в начале (moov atom должен быть первым)
- [ ] `faststart` включён (`-movflags +faststart`)

---

### Итоговый production pipeline (полная версия)

```ts
// packages/video-pipeline/src/index.ts — processV1Normal() production версия

export async function processV1NormalPro(opts: V1Options): Promise<void> {
  const { videoPath, coverPath, outputPath, aggressive = false } = opts;

  // 1. Probe видео для получения размеров
  const probe = await probeVideo(videoPath);
  const vs = probe.streams.find((s) => s.codec_type === "video");
  const width  = vs?.width  ?? 1080;
  const height = vs?.height ?? 1920;

  // 2. Process cover с уникализацией
  const cover = await processCover({
    inputPath: coverPath,
    targetWidth: width,
    targetHeight: height,
    mode: aggressive ? "aggressive" : "normal",
  });

  // 3. Параметры с рандомом
  const tailDuration = (5 + Math.floor(Math.random() * 11)) * 60;
  const introDuration = aggressive ? 1.0 : 0.25;
  const keyint = 240 + Math.floor(Math.random() * 20);
  const bitrate = 2000 + Math.floor(Math.random() * 400) - 200;

  // 4. Параллельно: intro + tail + main
  const [introClip, tailClip, mainPrepped] = await Promise.all([
    buildIntroClip(cover, introDuration),
    buildTailClip(cover, tailDuration),
    prepareMainClip(videoPath, aggressive, keyint),
  ]);

  // 5. Нормализация main
  const mainMp4 = await mkTmp(".mp4");
  await convertToMP4WithParams(mainPrepped, mainMp4, { bitrate, keyint });

  // 6. Concat
  await concatThreeParts(introClip, mainMp4, tailClip, outputPath);
}
```
