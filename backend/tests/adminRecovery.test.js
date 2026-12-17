"use strict";
// The server-side recovery command (scripts/adminRecovery.js -> utils/adminRecovery.js), tested with an in-memory stand-in.
// It is never run against a real database by these tests. All names, e-mails and passwords are made up.
const test = require("node:test");
const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { run, parseArgs } = require("../utils/adminRecovery");

const DB = "findyourturf_example";
let rows;
let writes; // every change attempted: [operation, filter, update]
let audits;
let out;

const clone = (o) => JSON.parse(JSON.stringify(o));
const sameId = (a, b) => String(a) === String(b);
const Admin = {
    find() {
        const q = { select() { return q; }, lean: async () => rows.map((r) => { const { password, ...rest } = clone(r); return rest; }) };
        return q;
    },
    async updateOne(filter, update) {
        writes.push(["updateOne", filter, update]);
        const row = rows.find((r) => sameId(r._id, filter._id) && (filter.role === undefined || r.role === filter.role));
        if (!row) return { modifiedCount: 0 };
        for (const [k, v] of Object.entries(update.$set || {})) row[k] = v;
        for (const k of Object.keys(update.$unset || {})) delete row[k];
        for (const [k, v] of Object.entries(update.$inc || {})) row[k] = (row[k] || 0) + v;
        return { modifiedCount: 1 };
    }
};
for (const name of ["deleteOne", "deleteMany", "findOneAndDelete", "remove", "drop", "insertMany", "create", "replaceOne"]) Admin[name] = async () => { writes.push([name]); throw new Error(`${name} must never be called`); };

const log = { log: (...a) => out.push(a.join(" ")), error: (...a) => out.push("ERR " + a.join(" ")) };
const runCmd = (args) => run(args, { Admin, databaseName: DB, log, writeAudit: async (e) => { audits.push(e); }, hash: (p) => bcrypt.hash(p, 4) });
const text = () => out.join("\n");

test.beforeEach(() => {
    rows = [
        { _id: "a1", name: "Old Super", email: "super@example.test", role: "superadmin", active: true, password: "HASH-SUPER", tokenVersion: 0 },
        { _id: "a2", name: "Old Admin", email: "plain@example.test", role: "admin", active: true, password: "HASH-ADMIN", tokenVersion: 0 },
        { _id: "a3", name: "Odd", email: "odd@example.test", role: "wizard", active: true, password: "HASH-ODD", tokenVersion: 0 },
        { _id: "a4", name: "No Role", email: "norole@example.test", active: true, password: "HASH-NONE", tokenVersion: 0 },
        { _id: "a5", name: "Proper", email: "proper@example.test", role: "manager", active: true, password: "HASH-MGR", tokenVersion: 0 }
    ];
    writes = []; audits = []; out = [];
});

test("arguments are read as --name or --name=value; the first plain word is the command", () => {
    assert.deepEqual(parseArgs(["fix-legacy-roles", "--apply", "--confirm-database=x", "--admin-as=staff"]), { command: "fix-legacy-roles", flags: { apply: true, "confirm-database": "x", "admin-as": "staff" } });
    assert.equal(parseArgs([]).command, undefined);
});

test("an unknown or missing command changes nothing and says how to use it", async () => {
    for (const args of [[], ["delete-everything"], ["--apply"]]) assert.equal(await runCmd(args), 2);
    assert.deepEqual(writes, []);
});

test("status is read-only: shows each account's saved role and the role that counts, and the owners count", async () => {
    assert.equal(await runCmd(["status"]), 0);
    assert.deepEqual(writes, []);
    assert.match(text(), /super@example\.test \| saved role: superadmin \| counts as: staff/);
    assert.match(text(), /norole@example\.test \| saved role: \(none saved\) \| counts as: owner/);
    assert.match(text(), /5 admin account\(s\); 1 active owner\(s\); 3 with an old\/unknown role value/);
    assert.equal(text().includes("HASH-"), false, "password hashes are never shown");
});

test("fix-legacy-roles without --apply is a dry run: it lists the plan and changes nothing", async () => {
    assert.equal(await runCmd(["fix-legacy-roles"]), 0);
    assert.deepEqual(writes, []);
    assert.match(text(), /DRY RUN/);
    assert.match(text(), /super@example\.test: role "superadmin" -> "owner" NOT DONE: check it in the `status` report, then repeat with --confirm-superadmin-to-owner/);
    assert.match(text(), /plain@example\.test: role "admin" -> "manager"/);
    assert.match(text(), /odd@example\.test: role "wizard" NEEDS MANUAL REVIEW/);
    out = [];
    assert.equal(await runCmd(["fix-legacy-roles", "--confirm-superadmin-to-owner"]), 0);
    assert.match(text(), /super@example\.test: role "superadmin" -> "owner"\n/);
    assert.doesNotMatch(text(), /NOT DONE/);
    assert.deepEqual(writes, [], "still a dry run");
    assert.equal(rows[0].role, "superadmin");
});

test("--apply alone, or with the wrong database name, is refused: nothing changes", async () => {
    assert.equal(await runCmd(["fix-legacy-roles", "--apply"]), 1);
    assert.equal(await runCmd(["fix-legacy-roles", "--apply", "--confirm-database=some_other_database"]), 1);
    assert.equal(await runCmd(["fix-legacy-roles", "--confirm-database=" + DB]), 0, "confirmation without --apply is still only a dry run");
    assert.deepEqual(writes, []);
    assert.match(text(), /Refused: to make changes add --apply together with --confirm-database=findyourturf_example/);
});

test("superadmin -> owner is NOT done by --apply alone: it needs --confirm-superadmin-to-owner; admin -> manager is done", async () => {
    assert.equal(await runCmd(["fix-legacy-roles", "--apply", `--confirm-database=${DB}`]), 0);
    assert.deepEqual(rows.map((r) => r.role), ["superadmin", "manager", "wizard", undefined, "manager"]);
    assert.equal(writes.length, 1);
    assert.match(text(), /NOT DONE/);
    assert.match(text(), /NEEDS MANUAL REVIEW/);
});

test("status shows the planned change for each old role and flags unknown values for manual review", async () => {
    await runCmd(["status"]);
    assert.match(text(), /super@example\.test .*planned: owner \(needs --confirm-superadmin-to-owner\)/);
    assert.match(text(), /plain@example\.test .*planned: manager/);
    assert.match(text(), /odd@example\.test .*NEEDS MANUAL REVIEW/);
    assert.match(text(), /1 need manual review/);
    assert.deepEqual(writes, []);
});

test("fix-legacy-roles --apply --confirm-database --confirm-superadmin-to-owner: superadmin -> owner, admin -> manager; unknown and proper roles untouched; each change logged", async () => {
    assert.equal(await runCmd(["fix-legacy-roles", "--apply", `--confirm-database=${DB}`, "--confirm-superadmin-to-owner"]), 0);
    assert.deepEqual(rows.map((r) => r.role), ["owner", "manager", "wizard", undefined, "manager"]);
    assert.equal(writes.length, 2);
    assert.deepEqual(audits.map((a) => [a.action, a.detail]), [["recovery.fix-legacy-roles", "role superadmin -> owner"], ["recovery.fix-legacy-roles", "role admin -> manager"]]);
    assert.match(text(), /Done: 2 account\(s\) changed/);
    // run again: nothing left but the unknown value
    out = []; writes = [];
    assert.equal(await runCmd(["fix-legacy-roles", "--apply", `--confirm-database=${DB}`, "--confirm-superadmin-to-owner"]), 0);
    assert.deepEqual(writes, []);
});

test("--admin-as=staff maps the plain 'admin' role to staff; any other value is refused", async () => {
    assert.equal(await runCmd(["fix-legacy-roles", "--admin-as=staff", "--apply", `--confirm-database=${DB}`]), 0);
    assert.equal(rows[1].role, "staff");
    assert.equal(await runCmd(["fix-legacy-roles", "--admin-as=owner"]), 2, "never promotes the plain admin role to owner");
});

test("a role changed by someone else while the command runs is not overwritten", async () => {
    const original = Admin.updateOne;
    Admin.updateOne = async (filter, update) => { rows[0].role = "staff"; return original(filter, update); }; // changed just before our write
    try {
        await runCmd(["fix-legacy-roles", "--apply", `--confirm-database=${DB}`, "--confirm-superadmin-to-owner"]);
    } finally {
        Admin.updateOne = original;
    }
    assert.equal(rows[0].role, "staff");
    assert.equal(audits.filter((a) => a.detail === "role superadmin -> owner").length, 0, "no log line for a change that did not happen");
});

test("restore-owner: refused while an active owner exists (unless told otherwise), then makes the account an active owner; dry run first", async () => {
    assert.equal(await runCmd(["restore-owner", "--email=super@example.test"]), 1, "the account with no role counts as an active owner");
    assert.match(text(), /already 1 active owner/);
    assert.deepEqual(writes, []);
    rows[3].active = false; // no active owner left
    out = [];
    assert.equal(await runCmd(["restore-owner", "--email=super@example.test"]), 0);
    assert.deepEqual(writes, [], "dry run");
    assert.equal(await runCmd(["restore-owner", "--email=super@example.test", "--apply"]), 1, "needs the database confirmation too");
    assert.equal(await runCmd(["restore-owner", "--email=super@example.test", "--apply", `--confirm-database=${DB}`]), 0);
    assert.equal(rows[0].role, "owner");
    assert.equal(rows[0].active, true);
    assert.equal(audits.at(-1).action, "recovery.restore-owner");
    assert.equal(rows[0].password, "HASH-SUPER", "the password is untouched");
});

test("restore-owner --even-if-owner-exists; unknown or invalid e-mail changes nothing", async () => {
    assert.equal(await runCmd(["restore-owner", "--email=proper@example.test", "--even-if-owner-exists", "--apply", `--confirm-database=${DB}`]), 0);
    assert.equal(rows[4].role, "owner");
    writes = [];
    assert.equal(await runCmd(["restore-owner", "--email=nobody@example.test", "--apply", `--confirm-database=${DB}`, "--even-if-owner-exists"]), 1);
    assert.equal(await runCmd(["restore-owner", "--email=not-an-address"]), 2);
    assert.equal(await runCmd(["restore-owner"]), 2);
    assert.deepEqual(writes, []);
});

test("issue-temp-password: dry run shows nothing secret; applied, it prints the password once, stores only a hash, forces a change, ends sessions", async () => {
    assert.equal(await runCmd(["issue-temp-password", "--email=norole@example.test"]), 0);
    assert.deepEqual(writes, []);
    assert.doesNotMatch(text(), /[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}/);
    out = [];
    assert.equal(await runCmd(["issue-temp-password", "--email=NoRole@Example.test", "--apply", `--confirm-database=${DB}`]), 0);
    const printed = /Temporary password for norole@example\.test .*: ([A-Za-z2-9]{4}(?:-[A-Za-z2-9]{4}){3})/.exec(text());
    assert.ok(printed, "the password is shown in the terminal");
    const row = rows[3];
    assert.notEqual(row.password, printed[1]);
    assert.equal(await bcrypt.compare(printed[1], row.password), true);
    assert.equal(row.mustChangePassword, true);
    assert.equal(row.tokenVersion, 1);
    assert.ok(new Date(row.tempPasswordExpiresAt) > new Date());
    assert.equal(row.role, undefined, "the role is not changed by this command");
    assert.equal(JSON.stringify(audits).includes(printed[1]), false, "the audit line never contains the password");
    assert.equal(audits.at(-1).detail, "temporary password issued");
    assert.equal(text().split(printed[1]).length - 1, 1, "shown exactly once");
});

test("nothing in the command can delete or create an account", async () => {
    for (const args of [["status"], ["fix-legacy-roles", "--apply", `--confirm-database=${DB}`, "--confirm-superadmin-to-owner"], ["restore-owner", "--email=super@example.test", "--even-if-owner-exists", "--apply", `--confirm-database=${DB}`], ["issue-temp-password", "--email=odd@example.test", "--apply", `--confirm-database=${DB}`]]) {
        await runCmd(args);
    }
    assert.equal(writes.filter(([op]) => op !== "updateOne").length, 0);
    assert.equal(rows.length, 5);
    const fs = require("fs");
    const path = require("path");
    for (const file of ["utils/adminRecovery.js", "scripts/adminRecovery.js"]) {
        const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
        assert.equal(/\.(deleteOne|deleteMany|findOneAndDelete|remove|drop|insertMany|create)\(/.test(source.replace(/AuditLog\.create/g, "")), false, `${file} must not delete or create admin accounts`);
        assert.equal(/dotenv|readFile/.test(source), false, `${file} must not read a .env file`);
    }
});

test("the command never prints the database address, hashes or anything but names and fixed text", async () => {
    await runCmd(["status"]);
    await runCmd(["fix-legacy-roles"]);
    assert.equal(/mongodb|HASH-|password"/i.test(text()), false);
});
