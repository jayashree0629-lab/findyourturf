"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseMongoUri, hostOfEnvText, validateTarget, setEnvLine } = require("../utils/localDatabase");
const { loadEnvFiles } = require("../utils/loadEnv");

const good = "mongodb+srv://fyt_app:pa%24%24w0rd@cluster0.abc123.mongodb.net/test?retryWrites=true&w=majority";

test("parseMongoUri returns user, host and database but never the password", () => {
    const t = parseMongoUri(good);
    assert.deepEqual(t, { scheme: "mongodb+srv", user: "fyt_app", host: "cluster0.abc123.mongodb.net", database: "test" });
    assert.ok(!JSON.stringify(t).includes("w0rd"));
    assert.equal(parseMongoUri("nonsense"), null);
});

test("validateTarget accepts the intended address and rejects wrong ones", () => {
    assert.deepEqual(validateTarget(good, { database: "test", allowedUser: "fyt_app" }), []);
    assert.match(validateTarget(good.replace("/test?", "/findyourturf_test?"), { database: "test" }).join(" "), /must be "test"/);
    assert.match(validateTarget(good.replace("/test?", "/?"), { database: "test" }).join(" "), /must be "test"/);
    assert.match(validateTarget(good, { blockedHosts: ["CLUSTER0.abc123.mongodb.net"] }).join(" "), /old cluster/);
    assert.match(validateTarget(good.replace("fyt_app", "someone"), { allowedUser: "fyt_app" }).join(" "), /must be "fyt_app"/);
    assert.match(validateTarget("mongodb://u:p@localhost/test").join(" "), /Atlas/);
    assert.match(validateTarget(good.replace("pa%24%24w0rd", "<password>")).join(" "), /placeholder/);
    assert.ok(validateTarget("").length > 0);
});

test("the test database stays reserved for tests", () => {
    const uri = good.replace("/test?", "/findyourturf_test?");
    assert.match(validateTarget(uri, { database: "test" }).join(" "), /reserved/);
    assert.deepEqual(validateTarget(uri, { database: "findyourturf_test" }), []);
});

test("hostOfEnvText reads only the host of the committed MONGODB_URI line", () => {
    const text = "# c\r\nMONGODB_USERNAME=a\r\nMONGODB_URI=\"mongodb+srv://u:p@cluster0.old999.mongodb.net/x\"\r\nJWT_SECRET=z\r\n";
    assert.equal(hostOfEnvText(text), "cluster0.old999.mongodb.net");
    assert.equal(hostOfEnvText("JWT_SECRET=z"), "");
});

test("setEnvLine replaces or appends one line and keeps everything else and the line endings", () => {
    assert.equal(setEnvLine("A=1\nMONGODB_URI=\nB=2\n", "MONGODB_URI", "x"), "A=1\nMONGODB_URI=x\nB=2\n");
    assert.equal(setEnvLine("A=1\r\nB=2\r\n", "MONGODB_URI", "x"), "A=1\r\nB=2\r\nMONGODB_URI=x\r\n");
    assert.equal(setEnvLine("", "K", "v"), "K=v\n");
});

test(".env.local is read first and wins over .env, but real environment variables win over both", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fyt-env-"));
    try {
        fs.writeFileSync(path.join(dir, ".env"), "FYT_T_A=from-env\nFYT_T_B=from-env\nFYT_T_C=from-env\n");
        fs.writeFileSync(path.join(dir, ".env.local"), "FYT_T_A=from-local\nFYT_T_B=from-local\n");
        process.env.FYT_T_B = "from-real-environment";
        const loaded = loadEnvFiles(dir);
        assert.deepEqual(loaded, [".env.local", ".env"]);
        assert.equal(process.env.FYT_T_A, "from-local");
        assert.equal(process.env.FYT_T_B, "from-real-environment");
        assert.equal(process.env.FYT_T_C, "from-env");
        assert.deepEqual(loadEnvFiles(path.join(dir, "missing")), []);
    } finally {
        for (const k of ["FYT_T_A", "FYT_T_B", "FYT_T_C"]) delete process.env[k];
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
