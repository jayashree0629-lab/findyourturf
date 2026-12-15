"use strict";

// The logic behind scripts/adminRecovery.js (the server-side recovery command). Kept separate so it can be tested with
// stand-ins. Nothing here connects to a database by itself, prints a secret, or deletes anything.
//
// Commands
//   status                                  read-only: every admin, the role as saved, the role that counts, active owners
//   fix-legacy-roles [--admin-as=manager]   accounts saved with an old role name: admin -> manager (or --admin-as=staff);
//                                           superadmin -> owner ONLY with --confirm-superadmin-to-owner, which is to be used after
//                                           the mapping was checked in the read-only `status` report. Any other unknown value is
//                                           flagged "NEEDS MANUAL REVIEW" and never changed.
//   restore-owner --email=<address>         make this existing account an active owner again (only when there is no active
//                                           owner, unless --even-if-owner-exists)
//   issue-temp-password --email=<address>   one-time temporary password for this account (shown once in this terminal,
//                                           stored only as a hash, must be changed at first sign-in)
//
// Every command that would CHANGE something is a dry run unless it gets BOTH --apply AND --confirm-database=<name of the
// database it is connected to>. A dry run prints exactly what would change and changes nothing.

const bcrypt = require("bcryptjs");
const { ROLES, roleOf } = require("./adminPermissions");
const { normaliseEmail } = require("./adminPolicy");
const { generateTempPassword, tempPasswordExpiry } = require("./tempPassword");

const LEGACY_ROLES = { superadmin: "owner", admin: "manager" };
const COMMANDS = ["status", "fix-legacy-roles", "restore-owner", "issue-temp-password"];

function parseArgs(argv) {
    const flags = {};
    const rest = [];
    for (const arg of argv) {
        const m = /^--([a-z-]+)(?:=(.*))?$/.exec(arg);
        if (m) flags[m[1]] = m[2] === undefined ? true : m[2];
        else rest.push(arg);
    }
    return { command: rest[0], flags };
}

const isOwnerRecord = (a) => a.active !== false && roleOf(a) === "owner";
const saved = (a) => (a.role === undefined || a.role === null || a.role === "" ? "(none saved)" : String(a.role));

// run(argv, { Admin, writeAudit, databaseName, log, hash })  ->  exit code (0 ok, 1 refused / nothing done, 2 bad usage)
async function run(argv, { Admin, writeAudit = async () => {}, databaseName = "", log = console, hash = (p) => bcrypt.hash(p, 12) }) {
    const { command, flags } = parseArgs(argv);
    if (!COMMANDS.includes(command)) {
        log.error(`Usage: node scripts/adminRecovery.js <${COMMANDS.join(" | ")}> [options]. Nothing was changed.`);
        return 2;
    }
    const apply = flags.apply === true;
    if (apply && flags["confirm-database"] !== databaseName) {
        log.error(`Refused: to make changes add --apply together with --confirm-database=${databaseName || "<database name>"} (the database this command is connected to). Nothing was changed.`);
        return 1;
    }
    const dry = !apply;
    const say = (text) => log.log(text);
    say(`${dry ? "DRY RUN (nothing will be changed)" : "APPLYING CHANGES"} | database: ${databaseName || "(unknown)"} | command: ${command}`);

    const admins = await Admin.find().select("-password").lean();
    const activeOwners = admins.filter(isOwnerRecord);

    if (command === "status") {
        for (const a of admins) {
            const plan = a.role && !ROLES.includes(a.role)
                ? (a.role === "superadmin" ? " | planned: owner (needs --confirm-superadmin-to-owner)" : a.role === "admin" ? " | planned: manager (or staff with --admin-as=staff)" : " | NEEDS MANUAL REVIEW (unknown role value, counts as staff)")
                : "";
            say(`- ${a.email} | saved role: ${saved(a)} | counts as: ${roleOf(a)} | ${a.active === false ? "switched off" : "active"}${a.mustChangePassword ? " | must change password" : ""}${plan}`);
        }
        const legacy = admins.filter((a) => a.role && !ROLES.includes(a.role));
        const review = legacy.filter((a) => !LEGACY_ROLES[a.role]);
        say(`${admins.length} admin account(s); ${activeOwners.length} active owner(s); ${legacy.length} with an old/unknown role value${review.length ? `; ${review.length} need manual review` : ""}.`);
        return 0;
    }

    if (command === "fix-legacy-roles") {
        const adminAs = flags["admin-as"] === undefined ? "manager" : flags["admin-as"];
        if (!["manager", "staff"].includes(adminAs)) { log.error("--admin-as must be manager or staff. Nothing was changed."); return 2; }
        const mapping = { ...LEGACY_ROLES, admin: adminAs };
        const todo = admins.filter((a) => typeof a.role === "string" && !ROLES.includes(a.role));
        if (!todo.length) { say("No account has an old role value. Nothing to do."); return 0; }
        let changed = 0;
        for (const a of todo) {
            const target = mapping[a.role];
            if (!target) { say(`- ${a.email}: role "${a.role}" NEEDS MANUAL REVIEW: not a known old name; left as it is (counts as staff). Fix it by hand.`); continue; }
            if (a.role === "superadmin" && flags["confirm-superadmin-to-owner"] !== true) {
                say(`- ${a.email}: role "superadmin" -> "owner" NOT DONE: check it in the \`status\` report, then repeat with --confirm-superadmin-to-owner.`);
                continue;
            }
            say(`- ${a.email}: role "${a.role}" -> "${target}"`);
            if (!dry) {
                const r = await Admin.updateOne({ _id: a._id, role: a.role }, { $set: { role: target } });
                if (r.modifiedCount === 1 || r.nModified === 1) {
                    changed += 1;
                    await writeAudit({ action: "recovery.fix-legacy-roles", detail: `role ${a.role} -> ${target}`, targetId: a._id });
                }
            }
        }
        say(dry ? "Dry run finished. Add --apply --confirm-database=<name> to make these changes." : `Done: ${changed} account(s) changed.`);
        return 0;
    }

    // the two commands that name one account
    const email = normaliseEmail(typeof flags.email === "string" ? flags.email : "");
    if (!email) { log.error("Give the account with --email=<address>. Nothing was changed."); return 2; }
    const target = admins.find((a) => a.email === email);
    if (!target) { log.error("No admin account with that e-mail address. Nothing was changed."); return 1; }

    if (command === "restore-owner") {
        if (activeOwners.length > 0 && flags["even-if-owner-exists"] !== true) {
            log.error(`Refused: there is already ${activeOwners.length} active owner(s). Use the Team screen, or add --even-if-owner-exists. Nothing was changed.`);
            return 1;
        }
        say(`- ${target.email}: role ${saved(target)} -> owner; ${target.active === false ? "switched off -> active" : "already active"}`);
        if (dry) { say("Dry run finished. Add --apply --confirm-database=<name> to make this change."); return 0; }
        await Admin.updateOne({ _id: target._id }, { $set: { role: "owner", active: true }, $unset: { disabledAt: "", disabledBy: "" } });
        await writeAudit({ action: "recovery.restore-owner", detail: `role ${saved(target)} -> owner, active`, targetId: target._id });
        say("Done.");
        return 0;
    }

    // issue-temp-password
    say(`- ${target.email}: a new one-time temporary password will be created; every session of this account ends; it must be changed at first sign-in`);
    if (dry) { say("Dry run finished. Add --apply --confirm-database=<name> to do this."); return 0; }
    const temporaryPassword = generateTempPassword();
    await Admin.updateOne({ _id: target._id }, {
        $set: { password: await hash(temporaryPassword), mustChangePassword: true, tempPasswordExpiresAt: tempPasswordExpiry() },
        $inc: { tokenVersion: 1 }
    });
    await writeAudit({ action: "recovery.issue-temp-password", detail: "temporary password issued", targetId: target._id });
    say(`Temporary password for ${target.email} (shown only now, not stored anywhere readable; valid 7 days): ${temporaryPassword}`);
    return 0;
}

module.exports = { run, parseArgs, LEGACY_ROLES, COMMANDS };
