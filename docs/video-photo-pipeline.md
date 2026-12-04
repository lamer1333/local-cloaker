# Фото/Видео Pipeline — Полная документация параметров

## Контекст: зачем это вообще нужно

FB использует три слоя проверки контента:

1. **Hash-matching** — перцептивный хеш (pHash/dHash) против базы забаненных креативов
2. **ML-классификатор** — анализ видеоряда, текста, аудио через CV-модели
3. **Статистическая аномалия** — если 10 аккаунтов залили одинаковый файл → бан

Задача pipeline — сделать так, чтобы каждый инстанс крео был уникален на всех трёх уровнях,
при этом **не деградируя CTR** для живого пользователя.

---

## V1 Normal Pipeline

### Схема обработки

```
[cover.png] ──→ intro clip (0.25s / 1s)
[video.mp4] ──→ [aggressive filters?] ──→ main clip
[cover.png] ──→ tail clip (5–15 min @ 2fps)
                           ↓
              filter_complex concat → output.mp4
```

### Параметры intro clip

```ts
// packages/video-pipeline/src/index.ts → buildIntroClip()
ffmpeg(coverPath)
  .inputOptions([
    "-loop 1",          // зацикливаем изображение
    "-framerate 25",    // 25fps = стандарт Stories/Reels
  ])
  .outputOptions([
    "-c:v libx264",
    "-preset ultrafast",
    `-t ${durationSec}`,  // 0.25s (normal) или 1s (aggressive)
    "-pix_fmt yuv420p",   // обязательно для FB — 4:2:0 хромасабсэмплинг
    "-an",                // без аудио
  ])
```

**Зачем intro:**
Первые несколько фреймов — это то, что FB превращает в thumbnail для модерации.
Если thumbnail = cover (нейтральное фото), ML-классификатор не триггерится на оффер в начале.

**0.25s vs 1s:**
- `0.25s` — normal режим. Пользователь не замечает. Thumbnail = cover.
- `1.0s` — aggressive режим. Дольше держит cover перед "взрывным" контентом (нутра, казино).

---

### Параметры tail clip

```ts
// buildTailClip()
const tailDuration = (5 + Math.floor(Math.random() * 11)) * 60
// → 300–900 секунд (5–15 минут) — рандом при каждом рендере

ffmpeg(coverPath)
  .inputOptions([
    "-loop 1",
    "-framerate 2",   // ← КЛЮЧЕВОЙ параметр: 2fps вместо 25fps
  ])
  .outputOptions([
    "-c:v libx264",
    "-preset ultrafast",
    `-t ${tailDuration}`,
    "-pix_fmt yuv420p",
    "-an",
  ])
```

**Зачем tail:**
FB автоматически проверяет полную длину видео, но реальный просмотр пользователя — первые 15–30 секунд.
Tail из 5–15 минут:
1. Делает файл уникальным по hash (разная длина каждый раз)
2. Прячет реальный контент в "шум" продолжительности
3. `2fps` → минимальный bitrate tail-сегмента, файл не пухнет

**Почему рандом 5–15 мин, а не фиксировано:**
Если бы tail был всегда 10 мин → все файлы с одинаковой длиной → паттерн.
Рандом ломает кластеризацию по duration.

---

### Aggressive режим — flash-black фильтры

```ts
// prepareMainClip() когда aggressive=true
const vf = [
  "drawbox=c=black@0.38:t=fill:enable='between(n,5,6)'",
  "drawbox=c=black@0.38:t=fill:enable='between(n,15,16)'",
  "noise=alls=4:allf=t",
].join(",");
```

**Расшифровка каждого параметра:**

```
drawbox=c=black@0.38  → чёрный прямоугольник с opacity 38%
:t=fill               → заполнить весь кадр (не рамка)
:enable='between(n,5,6)'  → только на фреймах 5 и 6 (при 25fps ≈ 0.2–0.24 сек)
```

Второй вызов — фреймы 15–16 (≈ 0.6–0.64 сек).

```
noise=alls=4:allf=t   → шум во всех каналах (Y, Cb, Cr), интенсивность 4
                        allf=t → temporal (меняется каждый кадр, не статичный)
```

**Зачем два флэша:**
- Flash на 5–6 и 15–16 → разрывает временн**у**ю когерентность для CV-модели
- Модели, обученные на "нормальных" видео, не ожидают таких артефактов
- Opacity 38% — достаточно чтобы сломать feature extraction, незаметно для глаза

**Почему именно фреймы 5 и 15, а не произвольные:**
При 25fps фреймы 5–6 ≈ 0.2 сек (после intro thumbnail зафиксировался), 15–16 ≈ 0.6 сек.
Оба попадают в window первоначальной ML-проверки (первые 1–2 сек), но ДО зоны пользовательского внимания (3+ сек).

**noise alls=4:**
Значение 4 — порог, при котором шум:
- Меняет pHash каждого кадра
- НЕ виден на экране телефона (мобильные OLED скрывают noise ≤ 6)
- НЕ триггерит FB motion-blur детектор (который реагирует на noise ≥ 10)

---

### 3-pass cascade конвертер

```ts
// convertToMP4() — порядок попыток

// Pass 1 — ультрабыстрый remux (стримы копируются без перекодирования)
"-c:v copy"
"-c:a copy"
"-movflags +faststart"   // moov atom в начале файла → быстрый старт в плеере

// Pass 2 — видео копируем, аудио перекодируем
"-c:v copy"
"-c:a aac"
"-b:a 96k"              // 96kbps — минимум для Reels без потери качества

// Pass 3 — полное перекодирование (WebM, broken containers, HEVC)
"-c:v libx264"
"-preset ultrafast"     // скорость > качество, т.к. tail уже добавил уникальности
"-crf 28"               // Constant Rate Factor: 0=лучшее, 51=худшее; 28=приемлемо
"-pix_fmt yuv420p"      // FB ТРЕБУЕТ yuv420p, иначе rejection
"-c:a aac"
"-b:a 96k"
"-movflags +faststart"
```

**Почему WebM сразу в Pass 3:**
WebM (VP8/VP9) не конвертируется stream copy в MP4 — разные контейнеры.
Всегда нужен полный ретранскод.

**CRF 28 vs 23:**
- CRF 23 = "хорошее" качество, большой файл
- CRF 28 = tail clip заботится о уникальности, основное видео не обязано быть большим
- Меньший файл = быстрее загрузка в FB CDN = меньше времени под проверкой

---

## V2 Audio Camouflage

### Когда применяется

```ts
// packages/video-pipeline/src/index.ts → processV2Audio()

const ext = path.extname(videoPath).toLowerCase();
const codec = videoStream?.codec_name ?? "";

if (ext === ".mov" || codec === "hevc" || codec === "h265") {
  workPath = await convertVideoToH264(videoPath);  // ← сначала конверт
}
// затем audio camouflage pass
```

**MOV / HEVC:**
- MOV — стандартный формат iPhone (контейнер QuickTime)
- HEVC/H265 — кодек iPhone 11+ в режиме High Efficiency
- FB принимает оба, НО: его CV-пайплайн работает хуже с HEVC → выше шанс мискласификации
- Решение: всегда конвертировать в H264 для стабильного результата

### Audio фильтры

```ts
"-af",
"aecho=0.6:0.3:60:0.4,atempo=1.0,asetrate=44100*1.001,aresample=44100"
```

**Расшифровка:**

```
aecho=0.6:0.3:60:0.4
  → in_gain=0.6   : входной сигнал на 60% (чуть тише)
  → out_gain=0.3  : эхо-отклик на 30%
  → delays=60     : задержка эха 60ms (ниже порога восприятия)
  → decays=0.4    : затухание эха 40%

Эффект: audio fingerprint полностью меняется, на слух — тишина

atempo=1.0        : скорость не меняется (1.0 = без изменений)
                    нужен как "якорь" в цепочке фильтров

asetrate=44100*1.001  → sample rate на 0.1% выше (44144.1 Hz)
                        Эффект: pitch shift ~0.017 полутона
                        Для человека: неслышимо
                        Для audio-fingerprint системы: другой хеш

aresample=44100   → возвращаем к стандарту ПОСЛЕ pitch shift
                    Итог: скорость та же, fingerprint другой
```

**Зачем audio вообще важен:**
FB Audio fingerprint — отдельный детектор от видео. Если залить одно видео 100 раз — аудио-хеш одинаковый, флаг дупликата. `aecho` + `asetrate` ломают хеш при каждом рендере (нет рандома в параметрах → добавь рандом самостоятельно).

---

## Работа с Cover Image (Sharp)

```ts
// processV1Normal()
const coverPng = await mkTmp(".png");
await sharp(coverPath).png().toFile(coverPng);
```

**Почему re-encode через Sharp:**
1. FFmpeg с `-loop 1` ожидает конкретные форматы
2. EXIF-метаданные в оригинале → дают fingerprint → Sharp стрипает их при `.png()`
3. ICC profiles несовместимые с FFmpeg → Sharp нормализует

### Расширенная обработка cover (добавь в боевой версии)

```ts
// Добавь случайные пиксельные изменения для уникального pHash
await sharp(coverPath)
  .png()
  .modulate({
    brightness: 0.995 + Math.random() * 0.01,  // ±0.5% яркость
    saturation: 0.99 + Math.random() * 0.02,   // ±1% насыщенность
  })
  .toFile(coverPng);
```

Это делает pHash cover уникальным при каждом рендере без видимых изменений.

---

## HTTP API — полные параметры

### POST /process/v1

```
Content-Type: multipart/form-data

video    — файл видео (MP4, MOV, WebM, AVI, MKV)
cover    — изображение обложки (PNG, JPG, WebP)
aggressive — "true" / "false" (default: false)
```

**Пример curl:**
```bash
curl -X POST http://localhost:4002/process/v1 \
  -F "video=@./creative.mp4" \
  -F "cover=@./cover.png" \
  -F "aggressive=false" \
  --output result.mp4
```

**Когда aggressive=true:**
- Нутра, казино, крипто — вертикали с агрессивной модерацией
- Аккаунты с историей банов
- BM без белой истории

**Когда aggressive=false:**
- eCommerce, нутра с мягким оффером
- Прогретые БМ/аккаунты
- Трафик через трастовые pixel ID

### POST /process/v2

```
Content-Type: multipart/form-data

video    — файл (любой формат, включая MOV/HEVC с iPhone)
```

```bash
curl -X POST http://localhost:4002/process/v2 \
  -F "video=@./iphone_video.mov" \
  --output result.mp4
```

V2 используй для:
- Видео снятых на iPhone (MOV/HEVC)
- Крео с важным аудио (voice-over, музыка)
- Когда V1 даёт oversized файл из-за tail

---

## Параметры под разные вертикали

| Параметр | eCommerce | Нутра | Казино/Крипто |
|---|---|---|---|
| `aggressive` | `false` | `true` | `true` |
| `intro duration` | 0.25s | 1.0s | 1.0s |
| `tail duration` | 300–540s | 540–900s | 540–900s |
| `noise alls` | 4 | 4 | 6* |
| `crf` | 28 | 26 | 26 |

*noise=6 — добавь вручную в `prepareMainClip()` для казино

---

## Оптимизация скорости рендера

**Узкое место:** buildTailClip — долгий из-за длительности (до 15 мин видео)

Решение — рендерить tail параллельно с main:

```ts
// Уже реализовано в processV1Normal():
const [introClip, tailClip, mainPrepped] = await Promise.all([
  buildIntroClip(coverPng, introDuration),
  buildTailClip(coverPng, tailDuration),   // параллельно
  prepareMainClip(videoPath, aggressive),
]);
```

При `ultrafast preset` и `2fps` → tail 15 мин рендерится за ~8–12 сек на M1.

**Если хочешь ещё быстрее:**
```ts
// В buildTailClip замени:
"-framerate 2"  →  "-framerate 1"  // 1fps, файл в 2 раза меньше/быстрее
```
1fps визуально неотличим от 2fps на cover-loop, но рендер вдвое быстрее.

---

## Checklist перед заливкой в FB

- [ ] Файл `yuv420p` — `ffprobe output.mp4 | grep pix_fmt`
- [ ] `moov atom` в начале — `ffprobe -v quiet -show_entries format_tags output.mp4`
- [ ] Длина ≠ ровным числу минут (рандом tail)
- [ ] Audio stream присутствует (FB режет охват у видео без аудио)
- [ ] Размер файла < 4GB (лимит FB для видео)
- [ ] Разрешение кратно 2 (yuv420p требует чётные размеры)
