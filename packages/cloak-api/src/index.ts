/**
 * Local equivalent of Supabase Edge Functions:
 *   POST /cloak-proxy  — bot decision for SPA (second-layer check)
 *   POST /cloak-track  — behavioural analytics (init / ping / end)
 *   GET  /admin/sessions — active sessions list for Admin UI
 *   GET  /health       — liveness probe
 */
import express from "express";
import cors from "cors";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import { mkdirSync } from "fs";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dir, "../../.data/cloaker.db");
mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    click_id      TEXT PRIMARY KEY,
    token         TEXT NOT NULL,
    path          TEXT,
    duration_sec  INTEGER NOT NULL DEFAULT 0,
    last_ping     INTEGER NOT NULL DEFAULT (unixepoch()),
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);

const insertSession = db.prepare(`
  INSERT OR IGNORE INTO sessions (click_id, token, path)
  VALUES (@click_id, @token, @path)
`);

const updateSession = db.prepare(`
  UPDATE sessions
  SET duration_sec = @duration_sec, last_ping = unixepoch()
  WHERE click_id = @click_id
`);

const selectWhiteUrls = db.prepare<[string]>(
  "SELECT white_urls FROM rules WHERE token = ?"
);

// ── Helpers ───────────────────────────────────────────────────────────────────

function pickWeighted(urls: Array<{ url: string; weight: number }>): string {
  const total = urls.reduce((s, u) => s + u.weight, 0);
  let r = Math.random() * total;
  for (const u of urls) {
    r -= u.weight;
    if (r <= 0) return u.url;
  }
  return urls[urls.length - 1].url;
}

/** Looks up the white (safe) URL for a token from the rules table. */
function getWhiteUrl(token: string): string {
  const row = selectWhiteUrls.get(token) as { white_urls: string } | undefined;
  if (!row) return "https://www.google.com";
  try {
    const urls: Array<{ url: string; weight: number }> = JSON.parse(row.white_urls);
    if (urls.length === 0) return "https://www.google.com";
    return pickWeighted(urls);
  } catch {
    return "https://www.google.com";
  }
}

/**
 * Returns true if the request looks like a bot / headless browser.
 * Checks UA string for automation markers and Accept-Language sanity.
 */
function detectBot(ua: string, acceptLang: string | undefined): boolean {
  // Missing or suspiciously short UA — real browsers always send one
  if (!ua || ua.trim().length < 10) return true;

  // Automation / headless markers (UA injected by tools or test runners)
  if (/headless|phantom|selenium|webdriver|puppeteer|playwright/i.test(ua)) return true;

  // Well-known crawler signatures
  if (/googlebot|bingbot|yandexbot|duckduckbot|slurp|baiduspider|sogou|exabot|ia_archiver|mj12bot|ahrefsbot|semrushbot|rogerbot|dotbot/i.test(ua)) return true;

  // Accept-Language wildcard only — no real browser sends just "*"
  if (acceptLang && /^\s*\*\s*$/.test(acceptLang)) return true;

  return false;
}

// ── App ───────────────────────────────────────────────────────────────────────
const app = express();
app.use(cors({ origin: "*" }));
app.use(express.json());

// ── Health ────────────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// ── cloak-proxy ───────────────────────────────────────────────────────────────
// Called by CloakView SPA to get the destination URL.
// Second-layer bot check: UA re-verified in browser fetch context.
app.post("/cloak-proxy", (req, res) => {
  const { tk, u, cid } = req.query as Record<string, string>;
  const ua = String(req.headers["x-cloak-ua"] ?? req.headers["user-agent"] ?? "");
  const acceptLang = req.headers["accept-language"] as string | undefined;

  if (!tk || !u) {
    res.status(400).json({ error: "tk and u required" });
    return;
  }

  const isBot = detectBot(ua, acceptLang);

  if (isBot) {
    res.json({
      destination: getWhiteUrl(tk),
      mode: "redirect",
      bot: true,
    });
    return;
  }

  res.json({
    destination: decodeURIComponent(u),
    mode: "iframe",
    bot: false,
    click_id: cid ?? null,
  });
});

// ── cloak-track ───────────────────────────────────────────────────────────────
// Receives behavioural events from CloakView.
app.post("/cloak-track", (req, res) => {
  const { click_id, token, event, duration_seconds, path: viewPath } = req.body as {
    click_id: string;
    token: string;
    event: "init" | "ping" | "end";
    duration_seconds: number;
    path?: string;
  };

  if (!click_id || !token || !event) {
    res.status(400).json({ error: "click_id, token, event required" });
    return;
  }

  if (event === "init") {
    insertSession.run({ click_id, token, path: viewPath ?? null });
  } else {
    updateSession.run({ click_id, duration_sec: Math.floor(duration_seconds ?? 0) });
  }

  res.json({ ok: true });
});

// ── Admin: active sessions ────────────────────────────────────────────────────
// Used by Admin UI to show live session list with durations.
app.get("/admin/sessions", (_req, res) => {
  const rows = db.prepare(`
    SELECT
      click_id,
      token,
      path,
      duration_sec,
      last_ping,
      created_at,
      (unixepoch() - created_at) AS age_sec
    FROM sessions
    ORDER BY last_ping DESC
    LIMIT 200
  `).all();
  res.json({ sessions: rows });
});

// ── Stats endpoint ────────────────────────────────────────────────────────────
app.get("/stats/:token", (req, res) => {
  const { token } = req.params;

  const hits = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(is_bot) AS bots,
      COUNT(*) - SUM(is_bot) AS humans
    FROM hits WHERE token = ?
  `).get(token);

  const sessions = db.prepare(`
    SELECT
      COUNT(*) AS total_sessions,
      AVG(duration_sec) AS avg_duration_sec,
      MAX(duration_sec) AS max_duration_sec
    FROM sessions WHERE token = ?
  `).get(token);

  res.json({ token, hits, sessions });
});

const PORT = Number(process.env.API_PORT ?? 4001);
app.listen(PORT, () => console.log(`cloak-api        http://localhost:${PORT}`));
