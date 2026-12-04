import express from "express";
import cors from "cors";
import { randomUUID } from "crypto";
import { detectBot } from "./bot-detector.js";
import { getRule, logHit, pickWeighted, upsertRule, listRules, deleteRule, getRuleStats, getGlobalStats, insertSession, updateSession, selectWhiteUrlsStmt, getActiveSessions, getSessionStats } from "./db.js";

const app = express();
app.use(express.json());
app.use(cors({ origin: "*" }));

// ── Health ────────────────────────────────────────────────────────────────────
app.get("/health", (_req, res) => res.json({ ok: true }));

// ── Admin API ─────────────────────────────────────────────────────────────────

app.get("/admin/rules", (_req, res) => {
  res.json(listRules());
});

app.post("/admin/rules", (req, res) => {
  const rule = req.body;
  if (!rule?.token || !rule?.white_urls || !rule?.black_urls) {
    res.status(400).json({ error: "token, white_urls, black_urls required" });
    return;
  }
  upsertRule(rule);
  res.json({ ok: true, token: rule.token });
});

app.delete("/admin/rules/:token", (req, res) => {
  const deleted = deleteRule(req.params.token);
  if (!deleted) { res.status(404).json({ error: "not found" }); return; }
  res.json({ ok: true });
});

app.get("/admin/stats", (_req, res) => {
  res.json(getGlobalStats());
});

app.get("/admin/stats/:token", (req, res) => {
  res.json(getRuleStats(req.params.token));
});

// ── Main redirect: /r/:token ──────────────────────────────────────────────────
app.get("/r/:token", (req, res) => {
  const { token } = req.params;
  const rule = getRule(token);

  if (!rule) {
    res.status(404).send("Not found");
    return;
  }

  const ua = (req.headers["user-agent"] ?? "") as string;
  const ip = (
    (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim()
    ?? req.socket.remoteAddress
    ?? ""
  );
  const cParam = req.query["c"] as string | undefined;
  const clickId = (req.query["click_id"] as string) ?? randomUUID();

  // V2: requires ?c= parameter — without it → White
  if (rule.c_required && !cParam) {
    const dest = pickWeighted(rule.white_urls);
    logHit({ token, click_id: clickId, is_bot: true, bot_reason: "no_c_param", ip, ua, country: null, routed_to: dest });
    res.redirect(302, dest);
    return;
  }

  const detection = detectBot(ua, ip);

  if (detection.isBot) {
    const dest = pickWeighted(rule.white_urls);
    logHit({ token, click_id: clickId, is_bot: true, bot_reason: detection.reason, ip, ua, country: null, routed_to: dest });
    res.redirect(302, dest);
    return;
  }

  // Human → route to CloakView SPA (/_view)
  const blackDest = pickWeighted(rule.black_urls);
  const viewUrl = buildViewUrl(token, blackDest, clickId);

  logHit({ token, click_id: clickId, is_bot: false, bot_reason: "clean", ip, ua, country: null, routed_to: blackDest });
  res.redirect(302, viewUrl);
});

function buildViewUrl(token: string, dest: string, cid: string): string {
  const SPA_URL = process.env.SPA_URL ?? "http://localhost:5173";
  const u = new URL("/_view", SPA_URL);
  u.searchParams.set("tk", token);
  u.searchParams.set("u", dest);
  u.searchParams.set("cid", cid);
  return u.toString();
}

// ── cloak-api routes (merged) ─────────────────────────────────────────────────

function detectBotUA(ua: string, acceptLang: string | undefined): boolean {
  if (!ua || ua.trim().length < 10) return true;
  if (/headless|phantom|selenium|webdriver|puppeteer|playwright/i.test(ua)) return true;
  if (/googlebot|bingbot|yandexbot|duckduckbot|slurp|baiduspider|sogou|exabot|ia_archiver|mj12bot|ahrefsbot|semrushbot|rogerbot|dotbot/i.test(ua)) return true;
  if (acceptLang && /^\s*\*\s*$/.test(acceptLang)) return true;
  return false;
}

function getWhiteUrlForToken(token: string): string {
  const row = selectWhiteUrlsStmt.get(token) as { white_urls: string } | undefined;
  if (!row) return "https://www.google.com";
  try {
    const urls: Array<{ url: string; weight: number }> = JSON.parse(row.white_urls);
    if (urls.length === 0) return "https://www.google.com";
    return pickWeighted(urls);
  } catch { return "https://www.google.com"; }
}

app.post("/cloak-proxy", (req, res) => {
  const { tk, u, cid } = req.query as Record<string, string>;
  const ua = String(req.headers["x-cloak-ua"] ?? req.headers["user-agent"] ?? "");
  const acceptLang = req.headers["accept-language"] as string | undefined;
  if (!tk || !u) { res.status(400).json({ error: "tk and u required" }); return; }
  if (detectBotUA(ua, acceptLang)) {
    res.json({ destination: getWhiteUrlForToken(tk), mode: "redirect", bot: true });
    return;
  }
  res.json({ destination: decodeURIComponent(u), mode: "iframe", bot: false, click_id: cid ?? null });
});

app.post("/cloak-track", (req, res) => {
  const { click_id, token, event, duration_seconds, path: viewPath } = req.body as {
    click_id: string; token: string; event: "init" | "ping" | "end";
    duration_seconds: number; path?: string;
  };
  if (!click_id || !token || !event) { res.status(400).json({ error: "click_id, token, event required" }); return; }
  if (event === "init") {
    insertSession.run({ click_id, token, path: viewPath ?? null });
  } else {
    updateSession.run({ click_id, duration_sec: Math.floor(duration_seconds ?? 0) });
  }
  res.json({ ok: true });
});

app.get("/admin/sessions", (_req, res) => {
  res.json({ sessions: getActiveSessions() });
});

app.get("/stats/:token", (req, res) => {
  const hits = getRuleStats(req.params.token);
  const sessions = getSessionStats(req.params.token);
  res.json({ token: req.params.token, hits, sessions });
});

const PORT = Number(process.env.PORT ?? process.env.REDIRECT_PORT ?? 4000);
app.listen(PORT, () => console.log(`redirect-server  http://localhost:${PORT}`));
