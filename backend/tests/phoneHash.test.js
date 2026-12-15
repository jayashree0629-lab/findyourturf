"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { hashPhone } = require("../utils/phone");

// Ids produced by the code BEFORE this change (sha256 of "<salt>:<phone>", first
// 12 hex characters), with made-up secrets. Stored posts, chats and hosted games
// hold ids like these, so they must never change.
const OLD = "made-up-old-jwt-secret-for-tests";
const PHONES = ["9000000001", "9876543210"];
const IDS_WITH_OLD_SECRET = ["ecd4460c47cc", "e0d0648ac38a"];
const IDS_WITH_NO_SECRET = ["4ed9547f878c", "40a314b39900"];

function withEnv(values, run) {
    const saved = { JWT_SECRET: process.env.JWT_SECRET, PHONE_HASH_SALT: process.env.PHONE_HASH_SALT };
    const set = (env) => {
        for (const [key, value] of Object.entries(env)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    };
    set({ JWT_SECRET: undefined, PHONE_HASH_SALT: undefined, ...values });
    try {
        return run();
    } finally {
        set(saved);
    }
}

const ids = () => PHONES.map((phone) => hashPhone(phone));

test("without PHONE_HASH_SALT, ids are exactly what they were", () => {
    assert.deepEqual(withEnv({ JWT_SECRET: OLD }, ids), IDS_WITH_OLD_SECRET);
});

test("an empty PHONE_HASH_SALT counts as not set", () => {
    assert.deepEqual(withEnv({ JWT_SECRET: OLD, PHONE_HASH_SALT: "" }, ids), IDS_WITH_OLD_SECRET);
});

test("with neither setting, ids are exactly what they were", () => {
    assert.deepEqual(withEnv({}, ids), IDS_WITH_NO_SECRET);
});

test("setting PHONE_HASH_SALT to the old JWT_SECRET changes no ids", () => {
    assert.deepEqual(withEnv({ JWT_SECRET: OLD, PHONE_HASH_SALT: OLD }, ids), IDS_WITH_OLD_SECRET);
});

test("after JWT_SECRET is replaced, PHONE_HASH_SALT keeps every id", () => {
    assert.deepEqual(withEnv({ JWT_SECRET: "made-up-new-jwt-secret", PHONE_HASH_SALT: OLD }, ids), IDS_WITH_OLD_SECRET);
});

test("replacing JWT_SECRET without PHONE_HASH_SALT would change ids", () => {
    assert.notDeepEqual(withEnv({ JWT_SECRET: "made-up-new-jwt-secret" }, ids), IDS_WITH_OLD_SECRET);
});
