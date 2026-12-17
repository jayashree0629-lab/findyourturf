"use strict";
// Offline: no database is opened. mongoose and the Admin model are stand-ins and all credentials are fake.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const bcrypt = require("bcryptjs");
const mongoose = require("mongoose");
const Admin = require("../models/Admin");

let calls;
let account;
mongoose.connect = async (uri, options) => { calls.push(["connect", uri, options]); };
mongoose.disconnect = async () => {};
Admin.findOne = async () => account;
Admin.create = async (doc) => { calls.push(["create", doc]); return doc; };
for (const name of ["deleteOne", "deleteMany", "findOneAndDelete", "findByIdAndDelete", "updateOne", "replaceOne"]) {
    Admin[name] = async () => { calls.push([name]); };
}

const { createAdmin, isLocalDatabase } = require("../createAdmin");
const { REFUSED_PASSWORD_HASHES } = require("../config/seedAdmin");

const PASSWORD = "fake-password-for-tests";
const URI = "mongodb://127.0.0.1:27017/findyourturf_test";
const env = (change) => ({ MONGODB_URI: URI, ADMIN_EMAIL: "Tester@Example.test", ADMIN_PASSWORD: PASSWORD, ...change });

let output;
const log = { log: (m) => output.push(m), error: (m) => output.push(m) };
const run = (change) => createAdmin(env(change), log);
const names = () => calls.map(([name]) => name);

test.beforeEach(() => { calls = []; output = []; account = null; });

const LOCAL = [
    "mongodb://localhost/findyourturf_test",
    "mongodb://127.0.0.1:27017/findyourturf_test",
    "mongodb://[::1]:27017/x",
    "mongodb://localhost:27017",
    "mongodb://user:fake%40pass@localhost:27017/db?authSource=admin",
    "mongodb://127.0.0.1/db?replicaSet=rs0&directConnection=true"
];
const NOT_LOCAL = [
    undefined,
    "",
    "mongodb+srv://user:pass@cluster0.example.test/test",
    "mongodb+srv://localhost/test",
    "mongodb://db.example.test:27017/test",
    "mongodb://10.0.0.5/test",
    "mongodb://localhost.example.test/test",
    "mongodb://127.0.0.1.example.test/test",
    "mongodb://localhost@db.example.test/test",
    "mongodb://localhost:27017@db.example.test/test",
    "mongodb://localhost/@db.example.test",
    "mongodb://user:pass@localhost/db?authSource=@db.example.test",
    "mongodb://localhost,db.example.test/test",
    "mongodb://localhost/test?proxyHost=db.example.test",
    "mongodb://localhost/test?%70roxyHost=db.example.test",
    " mongodb://localhost/test"
];

test("only addresses on this computer count as local", () => {
    for (const uri of LOCAL) assert.equal(isLocalDatabase(uri), true, uri);
    for (const uri of NOT_LOCAL) assert.equal(isLocalDatabase(uri), false, String(uri));
});

test("any other address is refused before a connection is attempted", async () => {
    for (const uri of NOT_LOCAL) assert.equal(await run({ MONGODB_URI: uri }), 1, String(uri));
    assert.deepEqual(calls, []);
});

test("there is no override for a remote database", async () => {
    const remote = "mongodb+srv://user:pass@cluster0.example.test/test";
    const code = await run({ MONGODB_URI: remote, ADMIN_TARGET: "cluster0.example.test/test", ADMIN_UPDATE_PASSWORD: "true", NODE_ENV: "test", ALLOW_REMOTE: "true" });
    assert.equal(code, 1);
    assert.deepEqual(calls, []);
});

test("email and password are both required", async () => {
    for (const change of [{ ADMIN_EMAIL: undefined }, { ADMIN_EMAIL: "  " }, { ADMIN_PASSWORD: undefined }, { ADMIN_PASSWORD: "" }, { ADMIN_PASSWORD: "   " }]) {
        assert.equal(await run(change), 1, JSON.stringify(change));
    }
    assert.deepEqual(calls, []);
});

test("a publicly known password is refused", async () => {
    const fingerprint = crypto.createHash("sha256").update("pretend-published-password").digest("hex");
    REFUSED_PASSWORD_HASHES.add(fingerprint);
    try {
        assert.equal(await run({ ADMIN_PASSWORD: "pretend-published-password" }), 1);
    } finally {
        REFUSED_PASSWORD_HASHES.delete(fingerprint);
    }
    assert.deepEqual(calls, []);
});

test("a new admin is created on a local database, with a hashed password", async () => {
    assert.equal(await run(), 0);
    assert.deepEqual(names(), ["connect", "create"]);
    assert.equal(calls[0][2].directConnection, true);
    const doc = calls[1][1];
    assert.equal(doc.email, "tester@example.test");
    assert.equal(await bcrypt.compare(PASSWORD, doc.password), true);
});

test("an existing account is never deleted, recreated or changed by default", async () => {
    account = { _id: "1", password: "original-hash", save: async () => calls.push(["save"]) };
    assert.equal(await run(), 1);
    assert.deepEqual(names(), ["connect"]);
    assert.equal(account.password, "original-hash");
});

test("asked to, it changes only that account's password, keeping the account", async () => {
    account = { _id: "1", password: "original-hash", save: async () => calls.push(["save"]) };
    assert.equal(await run({ ADMIN_UPDATE_PASSWORD: "true" }), 0);
    assert.deepEqual(names(), ["connect", "save"]);
    assert.equal(account._id, "1");
    assert.equal(await bcrypt.compare(PASSWORD, account.password), true);
});

test("no password or connection string is ever printed, even on errors", async () => {
    const uri = "mongodb://dbuser:fake-db-password@localhost/db";
    await run({ MONGODB_URI: uri });
    const connect = mongoose.connect;
    mongoose.connect = async () => { throw new Error(`could not reach ${uri} with ${PASSWORD}`); };
    try {
        assert.equal(await run({ MONGODB_URI: uri }), 1);
    } finally {
        mongoose.connect = connect;
    }
    await run({ MONGODB_URI: "mongodb://dbuser:fake-db-password@db.example.test/x" });
    const printed = output.join("\n");
    for (const secret of [PASSWORD, "fake-db-password", "mongodb://dbuser"]) assert.equal(printed.includes(secret), false, secret);
});

test("it does not load .env", () => {
    assert.equal(Object.keys(require.cache).some((file) => /[\\/]dotenv[\\/]/.test(file)), false);
});

test("run from the command line against a remote database, it refuses and exits 1", () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, "..", "createAdmin.js")], {
        env: { ...process.env, ...env({ MONGODB_URI: "mongodb+srv://user:fake-db-password@cluster0.example.test/test" }) },
        encoding: "utf8",
        timeout: 30000
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Refused/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(PASSWORD), false);
    assert.equal(`${result.stdout}${result.stderr}`.includes("fake-db-password"), false);
});
