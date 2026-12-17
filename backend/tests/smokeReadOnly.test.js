"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseArgs, run } = require("../scripts/smokeReadOnly");

const quiet = { log() {} };

// A fake server: healthy by default; each flaw can be switched on.
function fakeFetch({ openAdmin = false, leakStack = false, allowEvil = false, noHeaders = false } = {}) {
    const calls = [];
    const impl = async (url, init = {}) => {
        const path = new URL(url).pathname;
        calls.push({ method: init.method || "GET", path });
        const headers = new Headers(noHeaders ? {} : { "x-content-type-options": "nosniff", "x-frame-options": "DENY", "strict-transport-security": "max-age=15552000" });
        const json = (status, body, extra = {}) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...Object.fromEntries(headers), ...extra } });
        if (init.method === "OPTIONS") {
            const origin = init.headers && init.headers.Origin;
            if (origin === "https://evil.example") return allowEvil ? json(204, {}, { "access-control-allow-origin": origin }) : json(403, {});
            return json(204, {}, { "access-control-allow-origin": origin });
        }
        if (path === "/") return json(200, { success: true });
        if (path === "/api/turfs") return json(200, [{ name: "t" }]);
        if (path.startsWith("/api/admin") || path === "/api/users" || path === "/api/registrations" || path === "/api/bookings/safety-status") return openAdmin ? json(200, []) : json(401, { success: false });
        return json(404, leakStack ? { message: "x", stack: "at Object.run (node_modules/x.js:1)" } : { message: "Not found" });
    };
    return { impl, calls };
}

test("argument parsing", () => {
    assert.equal(parseArgs(["--base=https://a.example/"]).base, "https://a.example");
    assert.ok(parseArgs([]).error);
    assert.ok(parseArgs(["--base=ftp://x"]).error);
    assert.ok(parseArgs(["--base=https://a.example", "--wat"]).error);
    assert.equal(parseArgs(["--base=https://a.example", "--production", "--origin=https://site.example/"]).origin, "https://site.example");
});

test("a healthy server passes every check, and only GET and OPTIONS are ever sent", async () => {
    const { impl, calls } = fakeFetch();
    const code = await run({ base: "https://api.example", origin: "https://site.example", production: true }, { fetchImpl: impl, log: quiet });
    assert.equal(code, 0);
    assert.ok(calls.every((c) => c.method === "GET" || c.method === "OPTIONS"));
});

test("it fails when an admin address is open, when a stack trace leaks, when a stranger's site is allowed, and when headers are missing", async () => {
    for (const flaw of [{ openAdmin: true }, { leakStack: true }, { allowEvil: true }, { noHeaders: true }]) {
        const { impl } = fakeFetch(flaw);
        assert.equal(await run({ base: "https://api.example", production: true }, { fetchImpl: impl, log: quiet }), 1, JSON.stringify(flaw));
    }
});

test("--production fails on a plain http address", async () => {
    const { impl } = fakeFetch();
    assert.equal(await run({ base: "http://api.example", production: true }, { fetchImpl: impl, log: quiet }), 1);
});
