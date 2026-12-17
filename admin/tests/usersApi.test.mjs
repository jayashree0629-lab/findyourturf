// Run with: node --test admin/tests/usersApi.test.mjs
// Loads the real api.js with a stand-in server address; fetch and storage are stand-ins.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/services/api.js", import.meta.url), "utf8")
    .replace(/import\s*\{\s*API_URL\s*\}\s*from\s*["']\.\/config["'];?/, 'const API_URL = "http://server.test";');

const storage = new Map();
let sent;
let reply;
globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    removeItem: (key) => storage.delete(key)
};
globalThis.window = { dispatchEvent: () => {} };
globalThis.fetch = async (url, options) => {
    sent = { url, options };
    return reply;
};

const { getUsers } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test("the user list is requested with the admin's login token", async () => {
    storage.set("token", "fake-admin-token");
    reply = { ok: true, status: 200, json: async () => [{ name: "Test Person" }] };
    assert.deepEqual(await getUsers(), [{ name: "Test Person" }]);
    assert.equal(sent.url, "http://server.test/api/users");
    assert.equal(sent.options.headers.Authorization, "Bearer fake-admin-token");
});

test("an expired login is still handled by signing the admin out", async () => {
    storage.set("token", "fake-expired-token");
    reply = { ok: false, status: 401, json: async () => ({ message: "Invalid or expired token" }) };
    await assert.rejects(getUsers(), /Invalid or expired token/);
    assert.equal(storage.has("token"), false);
});
