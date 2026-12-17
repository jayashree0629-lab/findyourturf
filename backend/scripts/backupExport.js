#!/usr/bin/env node
/*
 * Manual, READ-ONLY database export (for clusters with no automatic backups).
 *
 *   export:  node scripts/backupExport.js export --db=<database> --out=<folder>
 *   verify:  node scripts/backupExport.js verify --db=<database> --out=<folder>/<backup-folder>
 *
 * The connection address is read from the environment variable BACKUP_MONGODB_URI.
 * It is never printed, never written to a file and never passed on the command line.
 * The tool only uses find / count / list-collections. It cannot change or delete anything.
 *
 * The export contains real personal data (names, phone numbers, password hashes).
 * Keep the folder private, outside the Git folder, and never e-mail or upload it.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { MongoClient } = require("mongodb");
const { EJSON } = require("bson");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : "";
}

function clean(message) {
  // Never let an address or credential reach the screen.
  return String(message || "").replace(/mongodb(\+srv)?:\/\/\S+/gi, "<address hidden>");
}

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function insideRepo(folder) {
  const rel = path.relative(REPO_ROOT, path.resolve(folder));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

async function connect() {
  const uri = process.env.BACKUP_MONGODB_URI;
  if (!uri) throw new Error("Set BACKUP_MONGODB_URI in this terminal first (see ATLAS_MANUAL_BACKUP_INSTRUCTIONS.md).");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20000, appName: "fyt-backup-export" });
  await client.connect();
  return client;
}

async function runExport(dbName, outRoot) {
  if (insideRepo(outRoot)) throw new Error("Choose an output folder OUTSIDE the project folder (the export holds personal data).");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(path.resolve(outRoot), `${dbName}-${stamp}`);
  fs.mkdirSync(dir, { recursive: true });
  const client = await connect();
  try {
    const db = client.db(dbName);
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
      .map((c) => c.name)
      .filter((n) => !n.startsWith("system."))
      .sort();
    if (!collections.length) throw new Error(`Database "${dbName}" has no collections (wrong database name?). Nothing exported.`);
    const manifest = { tool: "backupExport", database: dbName, startedAt: new Date().toISOString(), collections: {} };
    for (const name of collections) {
      const file = path.join(dir, `${name}.jsonl`);
      const fd = fs.openSync(file, "w");
      let count = 0;
      try {
        const cursor = db.collection(name).find({});
        for await (const doc of cursor) {
          fs.writeSync(fd, EJSON.stringify(doc, { relaxed: false }) + "\n");
          count += 1;
        }
      } finally {
        fs.closeSync(fd);
      }
      const indexes = await db.collection(name).indexes();
      manifest.collections[name] = { documents: count, sha256: sha256(file), indexes: indexes.map((i) => ({ name: i.name, key: i.key, unique: !!i.unique })) };
      console.log(`  ${name.padEnd(22)} ${String(count).padStart(7)} documents`);
    }
    manifest.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    console.log(`\nExport finished: ${dir}`);
    console.log("Next: run the verify command, then store the folder privately (do not put it in Git).");
  } finally {
    await client.close();
  }
}

async function runVerify(dbName, dir) {
  const manifestPath = path.join(path.resolve(dir), "manifest.json");
  if (!fs.existsSync(manifestPath)) throw new Error("manifest.json not found in that folder.");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const client = await connect();
  let problems = 0;
  try {
    const db = client.db(dbName);
    for (const [name, info] of Object.entries(manifest.collections)) {
      const file = path.join(path.resolve(dir), `${name}.jsonl`);
      let note = "ok";
      if (!fs.existsSync(file)) { note = "FILE MISSING"; problems += 1; }
      else {
        const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
        for (const line of lines) { try { EJSON.parse(line); } catch (e) { note = "UNREADABLE LINE"; break; } }
        if (note === "ok" && sha256(file) !== info.sha256) note = "FILE CHANGED SINCE EXPORT";
        if (note === "ok" && lines.length !== info.documents) note = `LINE COUNT ${lines.length} != ${info.documents}`;
        if (note !== "ok") problems += 1;
      }
      const now = await db.collection(name).countDocuments();
      const drift = now === info.documents ? "" : `  (database now has ${now}; changed since export, normal on a live site)`;
      console.log(`  ${name.padEnd(22)} file ${String(info.documents).padStart(7)}  ${note}${drift}`);
    }
  } finally {
    await client.close();
  }
  console.log(problems ? `\nVERIFY FAILED: ${problems} problem(s). Do not rely on this backup.` : "\nVERIFY PASSED: every file is readable, unchanged and matches its recorded count.");
  process.exitCode = problems ? 1 : 0;
}

(async () => {
  const mode = process.argv[2];
  const db = arg("db");
  const out = arg("out");
  if (!["export", "verify"].includes(mode) || !db || !out) {
    console.log("Usage:\n  node scripts/backupExport.js export --db=<database> --out=<folder outside the project>\n  node scripts/backupExport.js verify --db=<database> --out=<the backup folder that export created>");
    process.exit(2);
  }
  if (mode === "export") await runExport(db, out);
  else await runVerify(db, out);
})().catch((e) => {
  console.error("FAILED: " + clean(e.message));
  process.exit(1);
});
