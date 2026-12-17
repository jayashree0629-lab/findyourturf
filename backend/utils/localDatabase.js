"use strict";

// Pure helpers for choosing and checking the database a LOCAL server talks to (used by scripts/localDatabase.js).
// Nothing here connects anywhere, and nothing returns or prints a password.

function parseMongoUri(uri) {
    const m = /^(mongodb(?:\+srv)?):\/\/([^:@/?#]+):([^@/?#]+)@([^/?#]+)\/([^?#]*)(?:\?[^#]*)?$/.exec(String(uri || "").trim());
    if (!m) return null;
    let database = m[5];
    try { database = decodeURIComponent(database); } catch { /* keep as is */ }
    return { scheme: m[1], user: decodeURIComponent(m[2]), host: m[4].toLowerCase(), database };
}

// The cluster the committed backend/.env points at (read from its text; only the host is used).
function hostOfEnvText(text) {
    const line = String(text || "").split(/\r?\n/).find((l) => /^\s*MONGODB_URI\s*=/.test(l));
    if (!line) return "";
    const parsed = parseMongoUri(line.replace(/^\s*MONGODB_URI\s*=\s*/, "").trim().replace(/^['"]|['"]$/g, ""));
    return parsed ? parsed.host : "";
}

// Returns a list of plain-language problems (empty = acceptable).
function validateTarget(uri, { database = "test", blockedHosts = [], allowedUser = "" } = {}) {
    const problems = [];
    const t = parseMongoUri(uri);
    if (!t) return ["The connection string is missing or not complete (it must look like mongodb+srv://<user>:<password>@<host>/<database>?...)."];
    if (t.scheme !== "mongodb+srv") problems.push("It must be an Atlas address (mongodb+srv://).");
    if (t.database !== database) problems.push(`The database in the address must be "${database}" (it is "${t.database || "(none)"}").`);
    if (t.database === "findyourturf_test" && database !== "findyourturf_test") problems.push('"findyourturf_test" is reserved for automated tests.');
    if (blockedHosts.map((h) => String(h).toLowerCase()).filter(Boolean).includes(t.host)) problems.push("This is the old cluster that the committed .env points at. Do not use it.");
    if (allowedUser && t.user !== allowedUser) problems.push(`The database user must be "${allowedUser}" (it is "${t.user}").`);
    if (/[<>]/.test(String(uri))) problems.push("The address still contains a <placeholder>.");
    return problems;
}

// Replace or add KEY=value in an env file's text, keeping every other line and the file's line endings.
function setEnvLine(text, key, value) {
    const src = String(text || "");
    const eol = src.includes("\r\n") ? "\r\n" : "\n";
    const lines = src.length ? src.split(/\r?\n/) : [];
    const re = new RegExp(`^\\s*${key}\\s*=`);
    let done = false;
    const out = lines.map((l) => (re.test(l) ? ((done = true), `${key}=${value}`) : l));
    if (!done) {
        if (out.length && out[out.length - 1] === "") out.splice(out.length - 1, 0, `${key}=${value}`);
        else out.push(`${key}=${value}`);
    }
    let result = out.join(eol);
    if (!result.endsWith(eol)) result += eol;
    return result;
}

module.exports = { parseMongoUri, hostOfEnvText, validateTarget, setEnvLine };
