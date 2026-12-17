"use strict";

// Real-database run for P4 Step 2 (admin team, temporary passwords). NOT part of `npm test`: it needs a running backend
// connected to a SEPARATE TEST database and made-up test admins. HTTP only. Never prints tokens or passwords.
//
//   FYT_BASE_URL=http://127.0.0.1:5014
//   FYT_TOKENS='{"owner":"..","manager":"..","staff":"..","legacy":".."}'   tokens of TEST admins (legacy = no role saved)
//   FYT_EXPIRED='{"email":"..","password":".."}'   a test member whose temporary password has already expired
//   FYT_RUN=<unique label>
//   node tests/integration/adminTeam.integration.js

const BASE = process.env.FYT_BASE_URL;
const TOKENS = process.env.FYT_TOKENS ? JSON.parse(process.env.FYT_TOKENS) : null;
const EXPIRED = process.env.FYT_EXPIRED ? JSON.parse(process.env.FYT_EXPIRED) : null;
const RUN = (process.env.FYT_RUN || "run").toLowerCase();
if (!BASE || !TOKENS || !EXPIRED) { console.error("Set FYT_BASE_URL, FYT_TOKENS and FYT_EXPIRED."); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "   <-- " + String(detail).replace(/[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}/g, "[temp]").slice(0, 300)}`); };

async function call(method, url, { who, token, body } = {}) {
    const bearer = token || (who ? TOKENS[who] : null);
    const res = await fetch(BASE + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}
const login = (email, password) => call("POST", "/api/auth/login", { body: { email, password } });
const TEMP = /^[A-Za-z2-9]{4}(-[A-Za-z2-9]{4}){3}$/;
const NEW_PW = `Brand-New-Passphrase-${RUN}-9`;

(async () => {
    console.log(`Run ${RUN}`);
    // 1. only owners
    for (const who of ["manager", "staff"]) {
        const l = await call("GET", "/api/admin/team", { who });
        const c = await call("POST", "/api/admin/team", { who, body: { name: "Nope Person", email: `nope-${RUN}@example.test`, role: "staff" } });
        check(`1  ${who} cannot list or add admins (403 / 403)`, l.status === 403 && c.status === 403 && l.json.code === "FORBIDDEN", `${l.status} ${c.status}`);
    }
    check("1b signed out: 401", (await call("GET", "/api/admin/team")).status === 401);
    const legacyList = await call("GET", "/api/admin/team", { who: "legacy" });
    check("1c the older account with no role may list the team (counts as owner)", legacyList.status === 200 && Array.isArray(legacyList.json.admins) && legacyList.json.admins.length >= 4, legacyList.text.slice(0, 120));
    check("1d the list never contains a password or hash", !/"password"|\$2[aby]\$/.test(legacyList.text));

    // 2. add a member
    const email = `member-${RUN}@example.test`;
    const add = await call("POST", "/api/admin/team", { who: "owner", body: { name: "Mia Member", email, role: "manager" } });
    check("2  owner adds a manager: 201, one-time temporary password, no-store", add.status === 201 && TEMP.test(add.json.temporaryPassword || "") && add.headers.get("cache-control") === "no-store" && add.json.admin.mustChangePassword === true, add.text);
    const temp = add.json.temporaryPassword; const memberId = add.json.admin && add.json.admin.id;
    check("2b adding the same e-mail again (other capitals) is refused (409)", (await call("POST", "/api/admin/team", { who: "owner", body: { name: "Mia Again", email: email.toUpperCase(), role: "staff" } })).status === 409);
    for (const [label, body] of [["bad role", { name: "Bad Role", email: `r-${RUN}@example.test`, role: "superadmin" }], ["bad e-mail", { name: "Bad Mail", email: "x", role: "staff" }], ["short name", { name: "x", email: `s-${RUN}@example.test`, role: "staff" }]]) {
        check(`2c ${label}: refused (400)`, (await call("POST", "/api/admin/team", { who: "owner", body })).status === 400);
    }

    // 3. first sign-in is locked to "change password"
    const first = await login(email, temp);
    check("3  the temporary password signs in, reply says mustChangePassword", first.status === 200 && first.json.admin.mustChangePassword === true && first.json.admin.role === "manager", first.text);
    const t1 = first.json.token;
    const blocked = await call("GET", "/api/bookings", { token: t1 });
    check("3b with the temporary password every other admin route is closed (403 PASSWORD_CHANGE_REQUIRED)", blocked.status === 403 && blocked.json.code === "PASSWORD_CHANGE_REQUIRED", blocked.text);
    const me1 = await call("GET", "/api/admin/me", { token: t1 });
    check("3c /api/admin/me still works and offers only the account permission", me1.status === 200 && JSON.stringify(me1.json.permissions) === '["account.self"]', me1.text);

    // 4. choosing the new password
    check("4  a weak new password is refused (400) and the account stays locked", (await call("POST", "/api/auth/change-password", { token: t1, body: { currentPassword: temp, newPassword: "short" } })).status === 400);
    check("4b the temporary password cannot be kept as the new password (400)", (await call("POST", "/api/auth/change-password", { token: t1, body: { currentPassword: temp, newPassword: temp } })).status === 400);
    const change = await call("POST", "/api/auth/change-password", { token: t1, body: { currentPassword: temp, newPassword: NEW_PW } });
    check("4c a good new password is accepted (200) and a fresh token is returned", change.status === 200 && !!change.json.token, change.text);
    check("4d the old token and the temporary password are dead (401 / 401)", (await call("GET", "/api/admin/me", { token: t1 })).status === 401 && (await login(email, temp)).status === 401);
    const second = await login(email, NEW_PW);
    check("4e the new password signs in normally (no mustChangePassword in the reply)", second.status === 200 && !("mustChangePassword" in second.json.admin), second.text);
    const t2 = second.json.token;
    check("4f the manager now reaches admin routes (bookings list 200) but not the team (403)", (await call("GET", "/api/bookings", { token: t2 })).status === 200 && (await call("GET", "/api/admin/team", { token: t2 })).status === 403);
    const me2 = await call("GET", "/api/admin/me", { token: t2 });
    check("4g /api/admin/me lists the manager's real permissions (includes payments.refund, not team.manage)", me2.json.permissions.includes("payments.refund") && !me2.json.permissions.includes("team.manage") && me2.json.admin.mustChangePassword === false, me2.text.slice(0, 200));

    // 5. role change, switch off / on
    const down = await call("PUT", `/api/admin/team/${memberId}`, { who: "owner", body: { role: "staff" } });
    check("5  owner demotes the manager to staff (200)", down.status === 200 && down.json.admin.role === "staff", down.text);
    const me3 = await call("GET", "/api/admin/me", { token: t2 });
    check("5b the SAME token now has staff permissions (no refund)", me3.json.admin.role === "staff" && !me3.json.permissions.includes("payments.refund"), me3.text.slice(0, 200));
    const off = await call("POST", `/api/admin/team/${memberId}/deactivate`, { who: "owner" });
    check("5c switching off signs them out at once (token 401, sign-in 401)", off.status === 200 && (await call("GET", "/api/admin/me", { token: t2 })).status === 401 && (await login(email, NEW_PW)).status === 401, off.text);
    const on = await call("POST", `/api/admin/team/${memberId}/activate`, { who: "owner" });
    check("5d switching on lets them sign in again", on.status === 200 && (await login(email, NEW_PW)).status === 200, on.text);

    // 6. reset password and unlock
    const reset = await call("POST", `/api/admin/team/${memberId}/reset-password`, { who: "owner" });
    check("6  reset gives a new one-time temporary password, no-store", reset.status === 200 && TEMP.test(reset.json.temporaryPassword || "") && reset.headers.get("cache-control") === "no-store", reset.text);
    check("6b the old password is dead; the new temporary one signs in and is flagged", (await login(email, NEW_PW)).status === 401 && (await login(email, reset.json.temporaryPassword)).json.admin?.mustChangePassword === true);
    for (let i = 0; i < 5; i += 1) await login(email, "wrong-wrong-wrong");
    const locked = await login(email, reset.json.temporaryPassword);
    const unlock = await call("POST", `/api/admin/team/${memberId}/unlock`, { who: "owner" });
    check("6c five wrong passwords lock the account (429); unlock lifts it", locked.status === 429 && unlock.status === 200 && (await login(email, reset.json.temporaryPassword)).status === 200, `${locked.status} ${unlock.status}`);

    // 7. expired temporary password
    const late = await login(EXPIRED.email, EXPIRED.password);
    check("7  an expired temporary password is refused (403 TEMP_PASSWORD_EXPIRED) after the right password", late.status === 403 && late.json.code === "TEMP_PASSWORD_EXPIRED" && !late.json.token, late.text);

    // 8. protections
    const ownerMe = await call("GET", "/api/admin/me", { who: "owner" });
    const ownId = ownerMe.json.admin.id;
    check("8  owner cannot change their own role / switch themself off / reset their own password here", (await call("PUT", `/api/admin/team/${ownId}`, { who: "owner", body: { role: "staff" } })).json.code === "CANNOT_CHANGE_OWN_ROLE" && (await call("POST", `/api/admin/team/${ownId}/deactivate`, { who: "owner" })).json.code === "CANNOT_DISABLE_SELF" && (await call("POST", `/api/admin/team/${ownId}/reset-password`, { who: "owner" })).json.code === "USE_CHANGE_PASSWORD");
    check("8b unknown or malformed ids give 404", (await call("PUT", `/api/admin/team/${"f".repeat(24)}`, { who: "owner", body: { role: "staff" } })).status === 404 && (await call("POST", "/api/admin/team/not-an-id/deactivate", { who: "owner" })).status === 404);

    // 9. my account
    const other = await login(email, reset.json.temporaryPassword);
    const so = await call("POST", "/api/admin/me/sign-out-everywhere", { token: other.json.token });
    check("9  sign-out-everywhere: the old token dies, the returned one works", so.status === 200 && (await call("GET", "/api/admin/me", { token: other.json.token })).status === 401 && (await call("GET", "/api/admin/me", { token: so.json.token })).status === 200, so.text);

    const failed = results.filter((r) => !r.ok);
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
    process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error("TEST RUN FAILED:", String(e.stack || e.message).slice(0, 400)); process.exit(3); });
