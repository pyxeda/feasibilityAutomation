import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
const files = readdirSync("migrations").filter((name) => name.endsWith(".sql")).sort();
if (!files.length) throw new Error("No SQL migrations found.");
const sqlite = new DatabaseSync(":memory:");
try { for (const file of files) { if (!/^\d{4}_.+\.sql$/.test(file)) throw new Error(`Invalid migration name: ${file}`); sqlite.exec(readFileSync(`migrations/${file}`, "utf8")); } const foreignKeys = sqlite.prepare("PRAGMA foreign_key_check").all(); if (foreignKeys.length) throw new Error("Migration foreign-key validation failed."); console.log(`Applied and validated ${files.length} migration(s) with real SQLite.`); } finally { sqlite.close(); }
