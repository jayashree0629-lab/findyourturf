"use strict";
// Offline: every database operation on the Admin model is an in-memory stand-in,
// and all emails and passwords are made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const Admin = require("../models/Admin");

process.env.JWT_SECRET = "test-only-secret-not-used-anywhere-else";

const EMAIL = "admin@turfhub.com"; // the seeder's default address
const FAKE = "fake-configured-password-for-tests";

let admins;
let writes; // every operation that could add, change or remove an account
let logs;

const record = (doc) => ({
    ...doc,
    async save() { writes.push("save"); return this; }
});
Admin.findOne = async (filter) => admins.find((a) => a.email === filter.email) || null;
Admin.create = async (doc) => {
    writes.push("create");
    const saved = record({ _id: `id-${admins.length + 1}`, ...doc });
    admins.push(saved);
    return saved;
};
for (const name of ["deleteOne", "deleteMany", "updateOne", "updateMany", "findOneAndUpdate", "findOneAndDelete", "replaceOne"]) {
    Admin[name] = async () => { writes.push(name); };
}

const seedAdmin = require("../config/seedAdmin");
const authRoutes = require("../routes/authRoutes");

const VARIABLES = ["SEED_ADMIN_EMAIL", "SEED_ADMIN_NAME", "SEED_ADMIN_PASSWORD", "SEED_ADMIN_RESET"];
const real = { log: console.log, warn: console.warn, error: console.error };

// One server start with the given settings.
async function start(settings = {}) {
    for (const name of VARIABLES) delete process.env[name];
    Object.assign(process.env, settings);
    for (const level of Object.keys(real)) console[level] = (...args) => logs.push(args.join(" "));
    try {
        await seedAdmin();
    } finally {
        Object.assign(console, real);
    }
}

async function account(email, password) {
    return record({ _id: "id-existing", name: "Existing", email, password: await bcrypt.hash(password, 4) });
}

let server;
let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());
test.beforeEach(() => { admins = []; writes = []; logs = []; });

const signIn = async (email, password) =>
    (await fetch(`${base}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password })
    })).status;

for (const [label, settings] of [
    ["missing", {}],
    ["empty", { SEED_ADMIN_PASSWORD: "" }],
    ["only spaces", { SEED_ADMIN_PASSWORD: "   " }]
]) {
    test(`password ${label}: no account is created, with a warning`, async () => {
        await start(settings);
        assert.deepEqual(writes, []);
        assert.equal(admins.length, 0);
        assert.match(logs.join("\n"), /SEED_ADMIN_PASSWORD is not set/);
    });
}

test("restarting without a password never brings a default admin back", async () => {
    for (let i = 0; i < 3; i += 1) await start({ SEED_ADMIN_EMAIL: EMAIL });
    assert.deepEqual(writes, []);
    assert.equal(admins.length, 0);
});

test("configured password: one account is created, stored hashed, and can sign in", async () => {
    await start({ SEED_ADMIN_PASSWORD: FAKE });
    assert.deepEqual(writes, ["create"]);
    assert.equal(admins[0].email, EMAIL);
    assert.notEqual(admins[0].password, FAKE);
    assert.equal(await bcrypt.compare(FAKE, admins[0].password), true);
    assert.equal(await signIn(EMAIL, FAKE), 200);
});

test("configured email and name are used, email tidied as before", async () => {
    await start({ SEED_ADMIN_PASSWORD: FAKE, SEED_ADMIN_EMAIL: "  Boss@Example.TEST ", SEED_ADMIN_NAME: "Boss" });
    assert.equal(admins[0].email, "boss@example.test");
    assert.equal(admins[0].name, "Boss");
});

test("the password is never written to the logs", async () => {
    await start({ SEED_ADMIN_PASSWORD: FAKE });
    await start({ SEED_ADMIN_PASSWORD: FAKE, SEED_ADMIN_RESET: "true" });
    assert.ok(logs.length > 0);
    assert.equal(logs.join("\n").includes(FAKE), false);
});

test("restarting with a password does not create a second account", async () => {
    for (let i = 0; i < 3; i += 1) await start({ SEED_ADMIN_PASSWORD: FAKE });
    assert.deepEqual(writes, ["create"]);
    assert.equal(admins.length, 1);
});

for (const [label, settings] of [
    ["no password configured", {}],
    ["a different password configured", { SEED_ADMIN_PASSWORD: FAKE }],
    ["SEED_ADMIN_RESET=true", { SEED_ADMIN_PASSWORD: FAKE, SEED_ADMIN_RESET: "true" }]
]) {
    test(`existing admin is left alone and can still sign in (${label})`, async () => {
        admins = [await account(EMAIL, "the-owners-own-password")];
        const before = admins[0].password;
        await start(settings);
        assert.deepEqual(writes, []);
        assert.equal(admins.length, 1);
        assert.equal(admins[0].password, before);
        assert.equal(await signIn(EMAIL, "the-owners-own-password"), 200);
        assert.equal(await signIn(EMAIL, FAKE), 401);
    });
}

test("a password on the publicly-known list is refused", async () => {
    const fingerprint = crypto.createHash("sha256").update("pretend-published-password").digest("hex");
    seedAdmin.REFUSED_PASSWORD_HASHES.add(fingerprint);
    try {
        await start({ SEED_ADMIN_PASSWORD: "pretend-published-password" });
    } finally {
        seedAdmin.REFUSED_PASSWORD_HASHES.delete(fingerprint);
    }
    assert.deepEqual(writes, []);
    assert.match(logs.join("\n"), /publicly known default/);
});

test("a database error does not stop the server starting", async () => {
    const findOne = Admin.findOne;
    Admin.findOne = async () => { throw new Error("stand-in database error"); };
    try {
        await assert.doesNotReject(start({ SEED_ADMIN_PASSWORD: FAKE }));
    } finally {
        Admin.findOne = findOne;
    }
    assert.match(logs.join("\n"), /Failed to seed admin account/);
});
