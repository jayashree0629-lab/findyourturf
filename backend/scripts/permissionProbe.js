#!/usr/bin/env node
/*
 * Read-only check of what a database user may do (least-privilege audit).
 *
 *   node scripts/permissionProbe.js --db=<database> [--expect=app|readonly]
 *
 * The connection address is read from the environment variable PROBE_MONGODB_URI. It is never printed or saved.
 * The tool only sends the "connectionStatus" command (it asks the server for the signed-in user's own roles and
 * privileges). It writes nothing, creates nothing, deletes nothing.
 *
 * Profile "app" = what FindYourTurf's backend needs on its own database, and nothing more:
 *   find, insert, update, remove          read and write records (the app deletes turfs, events, bookings, ...)
 *   createIndex, listIndexes              start-up index guard and automatic indexes
 *   createCollection                      first use of new collections (audit log, alerts, sign-in locks)
 *   (killCursors is not offered by Atlas custom roles; MongoDB lets a user close its own cursors anyway)
 *   listCollections                       database level; used when collections are created
 * Anything else (dropping collections or indexes, renaming, user or role management, other databases, cluster
 * level actions) is reported as EXTRA and counts as a failure for the "app" profile.
 */
"use strict";

const { MongoClient } = require("mongodb");

const PROFILES = {
  app: {
    required: ["find", "insert", "update", "remove", "createIndex", "listIndexes", "createCollection", "listCollections"],
    // Allowed on top of "required" only because Atlas always bundles them with the above; none is dangerous.
    tolerated: [],
  },
  readonly: {
    required: ["find", "listIndexes", "listCollections"],
    tolerated: ["killCursors", "collStats", "dbStats", "dbHash", "indexStats", "changeStream", "listSearchIndexes", "planCacheRead"],
  },
};

function arg(name) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : "";
}

function clean(message) {
  return String(message || "").replace(/mongodb(\+srv)?:\/\/\S+/gi, "<address hidden>");
}

(async () => {
  const dbName = arg("db");
  const profileName = arg("expect") || "app";
  const profile = PROFILES[profileName];
  const uri = process.env.PROBE_MONGODB_URI;
  if (!dbName || !profile) {
    console.log("Usage: node scripts/permissionProbe.js --db=<database> [--expect=app|readonly]   (needs PROBE_MONGODB_URI)");
    process.exit(2);
  }
  if (!uri) {
    console.log("Set PROBE_MONGODB_URI in this terminal first (see DATABASE_USER_SETUP.md).");
    process.exit(2);
  }

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 20000, appName: "fyt-permission-probe" });
  try {
    await client.connect();
    const status = await client.db("admin").command({ connectionStatus: 1, showPrivileges: true });
    const info = status.authInfo || {};
    const roles = (info.authenticatedUserRoles || []).map((r) => `${r.role}@${r.db}`);
    const privileges = info.authenticatedUserPrivileges || [];

    const onTarget = new Set(); // actions on every collection of the target database
    const elsewhere = []; // anything outside the target database, or cluster-wide
    for (const p of privileges) {
      const r = p.resource || {};
      if (r.db === dbName && (r.collection === "" || r.collection === undefined)) p.actions.forEach((a) => onTarget.add(a));
      else if (r.db === dbName) elsewhere.push(`${dbName}.${r.collection}: ${p.actions.join(",")}`); // single collection only
      else elsewhere.push(`${r.cluster ? "(cluster-wide)" : `${r.db || "?"}.${r.collection || "*"}`}: ${p.actions.join(",")}`);
    }

    const missing = profile.required.filter((a) => !onTarget.has(a));
    const extra = [...onTarget].filter((a) => !profile.required.includes(a) && !profile.tolerated.includes(a)).sort();
    const otherDbActions = elsewhere.filter((x) => !x.startsWith(`${dbName}.`));

    console.log(`Profile checked: ${profileName}   Database: ${dbName}`);
    console.log(`Roles of the signed-in user: ${roles.join(", ") || "(none)"}`);
    console.log(`Actions on every collection of "${dbName}": ${[...onTarget].sort().join(", ") || "(none)"}`);
    console.log(`MISSING (needed, not granted): ${missing.join(", ") || "none"}`);
    console.log(`EXTRA (granted, not needed):   ${extra.join(", ") || "none"}`);
    console.log(`Rights on any other database or cluster-wide: ${otherDbActions.length ? otherDbActions.length + " entry(ies): " + otherDbActions.map((x) => x.split(":")[0]).join(", ") : "none"}`);
    const ok = !missing.length && !extra.length && !otherDbActions.length;
    console.log(ok ? `\nRESULT: PASS. This user matches the "${profileName}" profile exactly.` : `\nRESULT: DOES NOT MATCH the "${profileName}" profile.`);
    process.exitCode = ok ? 0 : 1;
  } finally {
    await client.close().catch(() => {});
  }
})().catch((e) => {
  console.error("FAILED: " + clean(e.message));
  process.exit(1);
});
