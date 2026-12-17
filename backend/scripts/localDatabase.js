"use strict";

// Chooses and checks the database the LOCAL backend uses. It never prints a password or the connection string.
//
//   set    reads the address from the variable LOCAL_MONGODB_URI (typed into a hidden prompt, see
//          docs/release/LOCAL_ENVIRONMENT.md), checks it, and saves it as MONGODB_URI in backend/.env.local (git-ignored).
//   check  connects with the settings the server itself would use and reports which cluster, database and user it reached
//          and what that user may do. It only reads; it writes nothing.
//
//   node scripts/localDatabase.js set    [--database=test] [--user=fyt_app]
//   node scripts/localDatabase.js check  [--database=test]

const fs = require("fs");
const path = require("path");
const dns = require("dns");
const { loadEnvFiles } = require("../utils/loadEnv");
const { parseMongoUri, hostOfEnvText, validateTarget, setEnvLine } = require("../utils/localDatabase");

const BACKEND = path.resolve(__dirname, "..");
const flag = (name, fallback) => {
    const hit = process.argv.slice(3).find((a) => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
};

function blockedHosts() {
    const file = path.join(BACKEND, ".env");
    return fs.existsSync(file) ? [hostOfEnvText(fs.readFileSync(file, "utf8"))] : [];
}

async function set() {
    const database = flag("database", "test");
    const user = flag("user", "fyt_app");
    const uri = process.env.LOCAL_MONGODB_URI || "";
    const problems = validateTarget(uri, { database, blockedHosts: blockedHosts(), allowedUser: user });
    if (problems.length) {
        console.error("Not saved:\n - " + problems.join("\n - "));
        return 1;
    }
    const file = path.join(BACKEND, ".env.local");
    const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    fs.writeFileSync(file, setEnvLine(before, "MONGODB_URI", uri.trim()));
    const t = parseMongoUri(uri);
    console.log(`Saved to backend/.env.local (git-ignored): user ${t.user}, host ${t.host}, database ${t.database}. The password was not printed.`);
    return 0;
}

async function check() {
    const database = flag("database", "test");
    const files = loadEnvFiles(BACKEND);
    console.log(`Settings files read: ${files.join(", ") || "(none)"}  (.env.local wins over .env)`);
    const uri = process.env.MONGODB_URI || "";
    const problems = validateTarget(uri, { database, blockedHosts: blockedHosts() });
    if (problems.length) {
        console.error("FAIL  the local settings do not point at the intended database:\n - " + problems.join("\n - "));
        return 1;
    }
    dns.setServers(["8.8.8.8", "8.8.4.4"]);
    const mongoose = require("mongoose");
    mongoose.set("autoIndex", false);
    mongoose.set("autoCreate", false);
    try {
        await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
        const db = mongoose.connection.db;
        const status = await db.admin().command({ connectionStatus: 1, showPrivileges: true });
        const who = (status.authInfo.authenticatedUsers || []).map((u) => u.user).join(", ");
        const roles = (status.authInfo.authenticatedUserRoles || []).map((r) => `${r.role}@${r.db}`).join(", ");
        const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith("system.")).sort();
        let documents = 0;
        for (const n of names) documents += await db.collection(n).estimatedDocumentCount();
        const host = mongoose.connection.host;
        console.log(`PASS  connected: database "${mongoose.connection.name}" on ${host}`);
        console.log(`      signed in as: ${who} | roles: ${roles}`);
        console.log(`      ${names.length} collections, ${documents} documents (read only; nothing was written)`);
        const ok = mongoose.connection.name === database;
        console.log(ok ? `PASS  this is the intended database "${database}"` : `FAIL  expected "${database}"`);
        return ok ? 0 : 1;
    } catch (error) {
        console.error(`FAIL  could not connect (${error && error.name}). Check the user name, password and that your IP is allowed in Atlas.`);
        return 1;
    } finally {
        await mongoose.disconnect().catch(() => {});
    }
}

if (require.main === module) {
    const command = process.argv[2];
    const task = command === "set" ? set : command === "check" ? check : null;
    if (!task) {
        console.error("Usage: node scripts/localDatabase.js set|check [--database=test] [--user=fyt_app]");
        process.exit(2);
    }
    task().then((code) => process.exit(code));
}

module.exports = { set, check };
