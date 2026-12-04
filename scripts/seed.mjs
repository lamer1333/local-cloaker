/**
 * Seed script — creates a test rule in the shared SQLite DB.
 * Run: npm run seed [token]
 */
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";
import { randomBytes } from "crypto";
import { mkdirSync } from "fs";

const __dir = path.dirname(fileURLToPath(import.meta.url));
// Shared DB path — must match packages/redirect-server/src/db.ts and packages/cloak-api/src/index.ts
const dbPath = path.resolve(__dir, "../packages/.data/cloaker.db");
mkdirSync(path.dirname(dbPath), { recursive: true });

const db = new Database(dbPath);

// Full schema (keep in sync with redirect-server/src/db.ts)
db.exec(`
  CREATE TABLE IF NOT EXISTS rules (
    token       TEXT PRIMARY KEY,
    name        TEXT NOT NULL DEFAULT '',
    version     INTEGER NOT NULL DEFAULT 2,
    white_urls  TEXT NOT NULL,
    black_urls  TEXT NOT NULL,
    countries   TEXT,
    devices     TEXT,
    sources     TEXT,
    delivery    TEXT NOT NULL DEFAULT '302',
    c_required  INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE TABLE IF NOT EXISTS hits (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    token       TEXT NOT NULL,
    click_id    TEXT,
    is_bot      INTEGER NOT NULL DEFAULT 0,
    bot_reason  TEXT,
    ip          TEXT,
    ua          TEXT,
    country     TEXT,
    routed_to   TEXT,
    ts          INTEGER NOT NULL DEFAULT (unixepoch())
  );

  CREATE INDEX IF NOT EXISTS hits_token ON hits(token);
`);

const token = process.argv[2] ?? randomBytes(6).toString("hex");

db.prepare(`
  INSERT OR REPLACE INTO rules (token, name, version, white_urls, black_urls, c_required, delivery)
  VALUES (@token, @name, @version, @white_urls, @black_urls, @c_required, @delivery)
`).run({
  token,
  name: "Test Rule",
  version: 2,
  white_urls: JSON.stringify([{ url: "https://example.com", weight: 100 }]),
  black_urls: JSON.stringify([
    { url: "https://gyozal.com/home", weight: 50 },
    { url: "https://gyozal.com/home", weight: 50 },
  ]),
  c_required: 1,
  delivery: "302",
});

console.log("✓ Rule created");
console.log("  Token   :", token);
console.log("  White   : https://example.com");
console.log("  Black   : https://gyozal.com/home");
console.log();
console.log("Cloaking link:");
console.log(`  http://localhost:4000/r/${token}`);
console.log();
console.log("Direct view:");
console.log(`  http://localhost:5173/_view?tk=${token}&u=${encodeURIComponent("https://gyozal.com/home")}&cid=test-001`);
