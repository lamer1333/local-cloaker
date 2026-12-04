# Деплой на бесплатный хостинг

## Архитектура в проде

| Сервис | Платформа | Что делает |
|--------|-----------|------------|
| `packages/redirect-server` | Railway | Редиректы + Admin API + cloak-proxy/track |
| `packages/video-pipeline` | Railway | Обработка видео (FFmpeg) |
| `packages/spa` | Vercel | React SPA (статика) |

---

## Шаг 1: Railway — redirect-server

1. Иди на [railway.app](https://railway.app) → Sign Up (GitHub)
2. New Project → Deploy from GitHub repo (или использовать CLI)
3. **Важно**: после создания сервиса → Settings → **Source → Root Directory** = `packages/redirect-server`
4. Environment Variables добавь:
   ```
   DB_PATH=/app/.data/cloaker.db
   SPA_URL=https://ВАШ-ДОМЕН.vercel.app
   NODE_ENV=production
   ```
5. После деплоя скопируй URL сервиса (вида `xxx.up.railway.app`)

---

## Шаг 2: Railway — video-pipeline

1. В том же Railway проекте → New Service → GitHub repo
2. Settings → **Root Directory** = `packages/video-pipeline`
3. Environment Variables:
   ```
   NODE_ENV=production
   ```
4. Скопируй URL сервиса

---

## Шаг 3: Vercel — SPA

1. Иди на [vercel.com](https://vercel.com) → Sign Up (GitHub)
2. New Project → выбери репо
3. **Framework Preset**: Vite
4. **Root Directory**: `packages/spa`
5. Environment Variables:
   ```
   VITE_REDIRECT_BASE=https://ВАШ-REDIRECT-SERVER.up.railway.app
   VITE_API_BASE=https://ВАШ-REDIRECT-SERVER.up.railway.app
   VITE_PIPELINE_BASE=https://ВАШ-PIPELINE.up.railway.app
   ```
6. Deploy

---

## Шаг 4: Обновить SPA_URL в Railway

Вернись в redirect-server на Railway и обнови:
```
SPA_URL=https://ВАШ-ДОМЕН.vercel.app
```

---

## Деплой через Railway CLI (альтернатива)

```bash
npm install -g @railway/cli
railway login

# redirect-server
cd packages/redirect-server
railway init
railway variables set DB_PATH=/app/.data/cloaker.db NODE_ENV=production
railway up

# video-pipeline
cd ../video-pipeline
railway init
railway variables set NODE_ENV=production
railway up
```

---

## Порты

Railway автоматически подставляет `PORT` env var — код уже поддерживает это.

---

## Примечание о данных

На бесплатном плане Railway данные SQLite хранятся **в памяти** — сбрасываются при рестарте.  
Для persistent storage нужен Railway Volume (платная функция) или замени SQLite на [Turso](https://turso.tech) (бесплатно, до 500 баз).
