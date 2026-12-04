import Database from "better-sqlite3";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
export const DB_PATH = process.env.DB_PATH ?? path.resolve(__dir, "../../.data/cloaker.db");
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS rules (
    token       TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    version     INTEGER NOT NULL DEFAULT 1,
    white_urls  TEXT NOT NULL,  -- JSON: [{url, weight}]
    black_urls  TEXT NOT NULL,  -- JSON: [{url, weight}]
    countries   TEXT,           -- JSON: string[] | null = any
    devices     TEXT,           -- JSON: string[] | null = any
    sources     TEXT,           -- JSON: string[] | null = any
    delivery    TEXT NOT NULL DEFAULT '302',  -- '302' | 'serve'
    c_required  INTEGER NOT NULL DEFAULT 0,   -- V2: require ?c= param
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS hits (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    token       TEXT NOT NULL,
    click_id    TEXT,
    is_bot      INTEGER NOT NULL,
    bot_reason  TEXT,
    ip          TEXT,
    ua          TEXT,
    country     TEXT,
    routed_to   TEXT,
    ts          INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE INDEX IF NOT EXISTS hits_token ON hits(token);

  CREATE TABLE IF NOT EXISTS sessions (
    click_id      TEXT PRIMARY KEY,
    token         TEXT NOT NULL,
    path          TEXT,
    duration_sec  INTEGER NOT NULL DEFAULT 0,
    last_ping     INTEGER NOT NULL DEFAULT (unixepoch()),
    created_at    INTEGER NOT NULL DEFAULT (unixepoch())
  );
`);

export interface WeightedURL {
  url: string;
  weight: number; // 0-100, must sum to 100
}

export interface Rule {
  token: string;
  name: string;
  version: 1 | 2;
  white_urls: WeightedURL[];
  black_urls: WeightedURL[];
  countries: string[] | null;
  devices: string[] | null;
  sources: string[] | null;
  delivery: "302" | "serve";
  c_required: boolean;
}

const selectRule = db.prepare<[string]>(
  "SELECT * FROM rules WHERE token = ?"
);

export function getRule(token: string): Rule | null {
  const row = selectRule.get(token) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    token: row.token as string,
    name: row.name as string,
    version: (row.version as number) as 1 | 2,
    white_urls: JSON.parse(row.white_urls as string),
    black_urls: JSON.parse(row.black_urls as string),
    countries: row.countries ? JSON.parse(row.countries as string) : null,
    devices: row.devices ? JSON.parse(row.devices as string) : null,
    sources: row.sources ? JSON.parse(row.sources as string) : null,
    delivery: row.delivery as "302" | "serve",
    c_required: !!(row.c_required as number),
  };
}

const insertRule = db.prepare(`
  INSERT OR REPLACE INTO rules
    (token, name, version, white_urls, black_urls, countries, devices, sources, delivery, c_required)
  VALUES
    (@token, @name, @version, @white_urls, @black_urls, @countries, @devices, @sources, @delivery, @c_required)
`);

export function upsertRule(rule: Rule): void {
  insertRule.run({
    token: rule.token,
    name: rule.name,
    version: rule.version,
    white_urls: JSON.stringify(rule.white_urls),
    black_urls: JSON.stringify(rule.black_urls),
    countries: rule.countries ? JSON.stringify(rule.countries) : null,
    devices: rule.devices ? JSON.stringify(rule.devices) : null,
    sources: rule.sources ? JSON.stringify(rule.sources) : null,
    delivery: rule.delivery,
    c_required: rule.c_required ? 1 : 0,
  });
}

const insertHit = db.prepare(`
  INSERT INTO hits (token, click_id, is_bot, bot_reason, ip, ua, country, routed_to)
  VALUES (@token, @click_id, @is_bot, @bot_reason, @ip, @ua, @country, @routed_to)
`);

export function logHit(params: {
  token: string;
  click_id: string | null;
  is_bot: boolean;
  bot_reason: string;
  ip: string;
  ua: string;
  country: string | null;
  routed_to: string;
}): void {
  insertHit.run({
    ...params,
    is_bot: params.is_bot ? 1 : 0,
    click_id: params.click_id ?? null,
    country: params.country ?? null,
  });
}

/** Weighted random pick from [{url, weight}] */
export function pickWeighted(urls: WeightedURL[]): string {
  const total = urls.reduce((s, u) => s + u.weight, 0);
  let r = Math.random() * total;
  for (const u of urls) {
    r -= u.weight;
    if (r <= 0) return u.url;
  }
  return urls[urls.length - 1].url;
}

// ── Admin queries ─────────────────────────────────────────────────────────────

const selectAllRules = db.prepare("SELECT * FROM rules ORDER BY created_at DESC");

export function listRules(): (Rule & { created_at: number })[] {
  const rows = selectAllRules.all() as Record<string, unknown>[];
  return rows.map((row) => ({
    token: row.token as string,
    name: row.name as string,
    version: (row.version as number) as 1 | 2,
    white_urls: JSON.parse(row.white_urls as string),
    black_urls: JSON.parse(row.black_urls as string),
    countries: row.countries ? JSON.parse(row.countries as string) : null,
    devices: row.devices ? JSON.parse(row.devices as string) : null,
    sources: row.sources ? JSON.parse(row.sources as string) : null,
    delivery: row.delivery as "302" | "serve",
    c_required: !!(row.c_required as number),
    created_at: row.created_at as number,
  }));
}

const deleteRuleStmt = db.prepare("DELETE FROM rules WHERE token = ?");

export function deleteRule(token: string): boolean {
  const info = deleteRuleStmt.run(token);
  return info.changes > 0;
}

export interface RuleStats {
  token: string;
  total: number;
  bots: number;
  humans: number;
  bot_reasons: Record<string, number>;
  last_hit_ts: number | null;
}

const statsForToken = db.prepare(`
  SELECT
    COUNT(*)                                    AS total,
    SUM(is_bot)                                 AS bots,
    SUM(CASE WHEN is_bot = 0 THEN 1 ELSE 0 END) AS humans,
    MAX(ts)                                     AS last_hit_ts
  FROM hits WHERE token = ?
`);

const reasonsForToken = db.prepare(`
  SELECT bot_reason, COUNT(*) AS cnt
  FROM hits WHERE token = ? AND is_bot = 1
  GROUP BY bot_reason
`);

export function getRuleStats(token: string): RuleStats {
  const row = statsForToken.get(token) as Record<string, unknown>;
  const reasons = reasonsForToken.all(token) as { bot_reason: string; cnt: number }[];
  const bot_reasons: Record<string, number> = {};
  for (const r of reasons) bot_reasons[r.bot_reason ?? "unknown"] = r.cnt;
  return {
    token,
    total: (row.total as number) ?? 0,
    bots: (row.bots as number) ?? 0,
    humans: (row.humans as number) ?? 0,
    bot_reasons,
    last_hit_ts: (row.last_hit_ts as number) ?? null,
  };
}

const globalStats = db.prepare(`
  SELECT
    COUNT(*)                                    AS total,
    SUM(is_bot)                                 AS bots,
    SUM(CASE WHEN is_bot = 0 THEN 1 ELSE 0 END) AS humans
  FROM hits
`);

const topTokens = db.prepare(`
  SELECT token, COUNT(*) AS cnt FROM hits
  GROUP BY token ORDER BY cnt DESC LIMIT 10
`);

const recentHits = db.prepare(`
  SELECT token, click_id, is_bot, bot_reason, ip, ua, routed_to, ts
  FROM hits ORDER BY ts DESC LIMIT 50
`);

export interface GlobalStats {
  total: number;
  bots: number;
  humans: number;
  top_tokens: { token: string; cnt: number }[];
  recent_hits: {
    token: string;
    click_id: string | null;
    is_bot: boolean;
    bot_reason: string;
    ip: string;
    ua: string;
    routed_to: string;
    ts: number;
  }[];
}

// ── Sessions (cloak-api merged) ───────────────────────────────────────────────

export const insertSession = db.prepare(`
  INSERT OR IGNORE INTO sessions (click_id, token, path)
  VALUES (@click_id, @token, @path)
`);

export const updateSession = db.prepare(`
  UPDATE sessions
  SET duration_sec = @duration_sec, last_ping = unixepoch()
  WHERE click_id = @click_id
`);

export const selectWhiteUrlsStmt = db.prepare<[string]>(
  "SELECT white_urls FROM rules WHERE token = ?"
);

export function getActiveSessions() {
  return db.prepare(`
    SELECT click_id, token, path, duration_sec, last_ping, created_at,
           (unixepoch() - created_at) AS age_sec
    FROM sessions ORDER BY last_ping DESC LIMIT 200
  `).all();
}

export function getSessionStats(token: string) {
  return db.prepare(`
    SELECT COUNT(*) AS total_sessions,
           AVG(duration_sec) AS avg_duration_sec,
           MAX(duration_sec) AS max_duration_sec
    FROM sessions WHERE token = ?
  `).get(token);
}

export function getGlobalStats(): GlobalStats {
  const row = globalStats.get() as Record<string, unknown>;
  const tops = topTokens.all() as { token: string; cnt: number }[];
  const recent = (recentHits.all() as Record<string, unknown>[]).map((r) => ({
    token: r.token as string,
    click_id: r.click_id as string | null,
    is_bot: !!(r.is_bot as number),
    bot_reason: r.bot_reason as string,
    ip: r.ip as string,
    ua: r.ua as string,
    routed_to: r.routed_to as string,
    ts: r.ts as number,
  }));
  return {
    total: (row.total as number) ?? 0,
    bots: (row.bots as number) ?? 0,
    humans: (row.humans as number) ?? 0,
    top_tokens: tops,
    recent_hits: recent,
  };
}
