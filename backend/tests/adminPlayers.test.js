"use strict";
// ============================================================================================================
// P4 STEP 3: player search, player profile, private notes, block / unblock, hiding of phone numbers by role, and the block
// being enforced where a player creates something new. Real routers and middleware over HTTP; the database collections are
// small in-memory stand-ins that understand exactly the filters and update operators the code uses.
// All people, numbers and e-mail addresses are made up.
// ============================================================================================================
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = "players-test-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

const Admin = require("../models/Admin");
const Visitor = require("../models/Visitor");
const Booking = require("../models/Booking");
const Registration = require("../models/Registration");
const AddonBooking = require("../models/AddonBooking");
const CommunityPost = require("../models/CommunityPost");
const PlayerRequest = require("../models/PlayerRequest");
const audit = require("../utils/audit");
const playerBlock = require("../utils/playerBlock");
const { maskPhone, maskEmail } = require("../utils/playerPrivacy");
const { hashPhone } = require("../utils/phone");
const { PERMISSION_NAMES, can } = require("../utils/adminPermissions");

// ---------------------------------------------------------------- generic in-memory collection
const sameId = (a, b) => String(a) === String(b);
const isDate = (v) => v instanceof Date;
function matches(row, filter = {}) {
    return Object.entries(filter).every(([key, cond]) => {
        if (key === "$or") return cond.some((f) => matches(row, f));
        const index = /^adminNotes\.(\d+)$/.exec(key);
        if (index) return (row.adminNotes || []).length <= Number(index[1]); // { "adminNotes.N": { $exists: false } }
        const value = row[key];
        if (cond instanceof RegExp) return typeof value === "string" && cond.test(value);
        if (cond && typeof cond === "object" && !isDate(cond)) {
            if ("$in" in cond) return cond.$in.includes(value);
            if ("$type" in cond) return isDate(value);
            if ("$not" in cond) return !matches(row, { [key]: cond.$not });
            if ("$exists" in cond) return (key in row) === cond.$exists;
        }
        return key === "_id" ? sameId(value, cond) : value === cond;
    });
}
const copy = (row) => structuredClone(row);
function chain(get) {
    const q = {
        _skip: 0, _limit: Infinity, _sort: null,
        select() { return q; }, populate() { return q; }, lean() { return q; },
        sort(spec) { q._sort = spec; return q; }, skip(n) { q._skip = n; return q; }, limit(n) { q._limit = n; return q; },
        then(res, rej) {
            return Promise.resolve().then(() => {
                let out = get();
                if (Array.isArray(out)) {
                    if (q._sort) {
                        const [[k, dir]] = Object.entries(q._sort);
                        out = [...out].sort((a, b) => (new Date(a[k] || 0) - new Date(b[k] || 0)) * (dir < 0 ? -1 : 1));
                    }
                    return out.slice(q._skip, q._skip + q._limit).map(copy);
                }
                return out ? copy(out) : null;
            }).then(res, rej);
        }
    };
    return q;
}
function install(Model, getRows) {
    Model.find = (filter) => chain(() => getRows().filter((r) => matches(r, filter)));
    Model.findById = (id) => chain(() => getRows().find((r) => sameId(r._id, id)) || null);
    Model.countDocuments = async (filter) => getRows().filter((r) => matches(r, filter)).length;
    Model.exists = async (filter) => (getRows().find((r) => matches(r, filter)) ? { _id: 1 } : null);
}
const stores = { visitors: [], bookings: [], registrations: [], addons: [], posts: [], requests: [] };
install(Visitor, () => stores.visitors);
install(Booking, () => stores.bookings);
install(Registration, () => stores.registrations);
install(AddonBooking, () => stores.addons);
install(CommunityPost, () => stores.posts);
install(PlayerRequest, () => stores.requests);
Visitor.findOneAndUpdate = (filter, update) => chain(() => {
    const row = stores.visitors.find((r) => matches(r, filter));
    if (!row) return null;
    for (const [k, v] of Object.entries(update.$set || {})) row[k] = v;
    for (const k of Object.keys(update.$unset || {})) delete row[k];
    for (const [k, v] of Object.entries(update.$push || {})) {
        row[k] = row[k] || [];
        row[k].push({ _id: `n${row[k].length + 1}`.padEnd(24, "0"), ...structuredClone(v) });
    }
    return row;
});

// ---------------------------------------------------------------- the admin accounts
const admins = {};
const mkAdmin = (key, role) => { admins[key] = { _id: String(Object.keys(admins).length + 1).padStart(24, "a"), email: `${key}@example.test`, name: key, active: true, tokenVersion: 0, ...(role ? { role } : {}) }; };
mkAdmin("owner", "owner"); mkAdmin("manager", "manager"); mkAdmin("staff", "staff"); mkAdmin("legacy", null);
Admin.findById = (id) => ({ select() { return this; }, lean: async () => Object.values(admins).find((a) => a._id === id) || null });
const tokenOf = (key) => jwt.sign({ adminId: admins[key]._id, email: admins[key].email, tv: 0 }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

// ---------------------------------------------------------------- app
const lines = [];
let previousSink; let server; let base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/admin/players", require("../routes/adminPlayerRoutes"));
    app.use("/api/visitors", require("../routes/visitorRoutes"));
    app.use("/api/users", require("../routes/userRoutes"));
    await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    previousSink = audit.setAuditSink(async (e) => { lines.push(e); });
});
test.after(() => { audit.setAuditSink(previousSink); server.close(); });

async function call(method, url, { who, body } = {}) {
    const res = await fetch(base + url, { method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(who ? { Authorization: `Bearer ${tokenOf(who)}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let json = {}; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, json, text, headers: res.headers };
}

const id = (n) => String(n).padStart(24, "b");
const PHONE_A = "9876543210";   // Asha
const PHONE_B = "9123456780";   // Bala
const PHONE_C = "9000000003";   // Chitra
let when;
test.beforeEach(() => {
    lines.length = 0;
    when = Date.now();
    stores.visitors = [
        { _id: id(1), name: "Asha Kumar", phone: PHONE_A, email: "asha.kumar@example.test", googleId: "g1", createdAt: new Date(when - 9e8), lastVisitedAt: new Date(when - 1000) },
        { _id: id(2), name: "Bala Murugan", phone: PHONE_B, email: "", createdAt: new Date(when - 8e8), lastVisitedAt: new Date(when - 2000) },
        { _id: id(3), name: "Chitra (Test) Devi", phone: PHONE_C, email: "chitra@example.test", createdAt: new Date(when - 7e8), lastVisitedAt: new Date(when - 3000), blockedAt: new Date(when - 5e6), blockedReason: "Abusive on chat", blockedBy: { email: "owner@example.test" } }
    ];
    stores.bookings = [
        { _id: id(11), contactPhone: PHONE_A, turf: { _id: id(90), name: "Green Turf" }, bookingDate: new Date(when + 86400000), startTime: "6:00 PM", endTime: "7:00 PM", status: "Confirmed", totalAmount: 800, paymentMethod: "Venue", paymentPlan: "full", paymentModel: "ledger", receivedTotal: 300, refundedTotal: 0, splitMembers: [{ name: "Friend", phone: "9333333333", paid: false }], createdAt: new Date(when - 5000) },
        { _id: id(12), contactPhone: PHONE_A, turf: { _id: id(90), name: "Green Turf" }, bookingDate: new Date(when - 86400000), startTime: "7:00 PM", endTime: "8:00 PM", status: "Cancelled", totalAmount: 800, paymentMethod: "Venue", paymentPlan: "full", paymentModel: "ledger", receivedTotal: 0, refundedTotal: 0, createdAt: new Date(when - 9000) },
        { _id: id(13), contactPhone: "+91" + PHONE_A, turf: { _id: id(90), name: "Green Turf" }, bookingDate: new Date(when - 2 * 86400000), startTime: "8:00 PM", endTime: "9:00 PM", status: "Confirmed", totalAmount: 1000, paymentMethod: "UPI", paymentPlan: "full", createdAt: new Date(when - 9500) },
        { _id: id(14), contactPhone: PHONE_B, turf: { _id: id(90), name: "Green Turf" }, bookingDate: new Date(when), startTime: "9:00 PM", endTime: "10:00 PM", status: "Confirmed", totalAmount: 500, paymentMethod: "Venue", paymentPlan: "full", createdAt: new Date(when - 100) }
    ];
    stores.registrations = [{ _id: id(21), captainPhone: PHONE_A, teamName: "Asha XI", status: "Pending", event: { _id: id(80), eventName: "Winter Cup" }, createdAt: new Date(when - 4000) }];
    stores.addons = [{ _id: id(31), contactPhone: PHONE_A, serviceName: "Photographer", type: "photography", bookingDate: new Date(when), startTime: "6:00 PM", quantity: 1, lineTotal: 1500, status: "Confirmed", createdAt: new Date(when - 3000) }];
    stores.posts = [{ _id: id(41), authorId: hashPhone(PHONE_A), text: "Anyone for a game on Sunday?", sport: "Cricket", createdAt: new Date(when - 2000) }];
    stores.requests = [{ _id: id(51), hostPhone: PHONE_A }];
});

// ---------------------------------------------------------------- masking helpers
test("masking: phone keeps only the last 4 digits, e-mail keeps its first letter and domain", () => {
    assert.equal(maskPhone("9876543210"), "******3210");
    assert.equal(maskPhone("+91 98765 43210"), "*******43210".slice(0, 0) + "*".repeat(8) + "3210");
    assert.equal(maskPhone(""), "");
    assert.equal(maskPhone("123"), "***");
    assert.equal(maskEmail("asha.kumar@example.test"), "a***@example.test");
    assert.equal(maskEmail(""), "");
    assert.equal(maskEmail("weird"), "***");
});

test("permissions: staff may view and search players only; owner and manager may also see contact details, notes and block", () => {
    for (const permission of ["players.contact", "players.notes", "players.block"]) {
        assert.deepEqual(["owner", "manager", "staff"].filter((r) => can(r, permission)), ["owner", "manager"], permission);
    }
    assert.equal(can("staff", "players.view"), true);
    assert.ok(PERMISSION_NAMES.includes("players.block"));
});

// ---------------------------------------------------------------- search
test("search: staff get masked phone and e-mail, owner and manager get them in full", async () => {
    const staff = await call("GET", "/api/admin/players?q=asha", { who: "staff" });
    assert.equal(staff.status, 200);
    assert.equal(staff.json.contactHidden, true);
    assert.deepEqual(staff.json.players.map((p) => [p.name, p.phone, p.email]), [["Asha Kumar", "******3210", "a***@example.test"]]);
    assert.equal(staff.text.includes(PHONE_A), false);
    assert.equal(staff.text.includes("asha.kumar@example.test"), false);
    for (const who of ["owner", "manager", "legacy"]) {
        const r = await call("GET", "/api/admin/players?q=asha", { who });
        assert.equal(r.json.contactHidden, false, who);
        assert.deepEqual(r.json.players.map((p) => [p.phone, p.email]), [[PHONE_A, "asha.kumar@example.test"]], who);
    }
});

test("search: staff cannot read numbers out piece by piece (no partial-number or e-mail search); full number works for everyone", async () => {
    for (const q of ["98765", "9876", "asha.kumar@example", "example.test", "@"]) {
        const r = await call("GET", `/api/admin/players?q=${encodeURIComponent(q)}`, { who: "staff" });
        assert.equal(r.status, 200);
        assert.deepEqual(r.json.players, [], `staff searching "${q}"`);
        assert.equal(r.json.total, 0);
    }
    for (const q of [PHONE_A, "+91 98765 43210", "09876543210"]) {
        const r = await call("GET", `/api/admin/players?q=${encodeURIComponent(q)}`, { who: "staff" });
        assert.deepEqual(r.json.players.map((p) => p.name), ["Asha Kumar"], `staff, full number "${q}"`);
    }
    // owners and managers may search by part of a number or by e-mail
    for (const who of ["owner", "manager"]) {
        assert.deepEqual((await call("GET", "/api/admin/players?q=98765", { who })).json.players.map((p) => p.name), ["Asha Kumar"]);
        assert.deepEqual((await call("GET", "/api/admin/players?q=chitra@example", { who })).json.players.map((p) => p.name), ["Chitra (Test) Devi"]);
    }
});

test("search: by name (any capitals, part of a name), no search text lists everyone, newest visit first, blocked filter", async () => {
    assert.deepEqual((await call("GET", "/api/admin/players?q=MURU", { who: "staff" })).json.players.map((p) => p.name), ["Bala Murugan"]);
    const all = await call("GET", "/api/admin/players", { who: "staff" });
    assert.deepEqual(all.json.players.map((p) => p.name), ["Asha Kumar", "Bala Murugan", "Chitra (Test) Devi"]);
    assert.equal(all.json.total, 3);
    assert.deepEqual((await call("GET", "/api/admin/players?blocked=true", { who: "staff" })).json.players.map((p) => p.name), ["Chitra (Test) Devi"]);
    assert.deepEqual((await call("GET", "/api/admin/players?blocked=false", { who: "staff" })).json.players.map((p) => p.name), ["Asha Kumar", "Bala Murugan"]);
    assert.equal((await call("GET", "/api/admin/players?blocked=maybe", { who: "staff" })).status, 400);
});

test("search: text that looks like a pattern is searched as plain text (no error, no wildcard)", async () => {
    for (const q of ["[a-", ".*", "\\", "a|b", "^A", "$", "A.*a"]) {
        const r = await call("GET", `/api/admin/players?q=${encodeURIComponent(q)}`, { who: "owner" });
        assert.equal(r.status, 200, q);
        assert.deepEqual(r.json.players, [], `"${q}" must not match as a pattern`);
    }
    assert.deepEqual((await call("GET", `/api/admin/players?q=${encodeURIComponent("(Test)")}`, { who: "owner" })).json.players.map((p) => p.name), ["Chitra (Test) Devi"]);
});

test("search: paging has a hard maximum, odd values are cleaned, lists / objects as search text are refused", async () => {
    assert.equal((await call("GET", "/api/admin/players?limit=1&page=2", { who: "staff" })).json.players[0].name, "Bala Murugan");
    const big = await call("GET", "/api/admin/players?limit=100000&page=-4", { who: "staff" });
    assert.equal(big.json.limit, 50);
    assert.equal(big.json.page, 1);
    const one = await call("GET", "/api/admin/players?limit=2", { who: "staff" });
    assert.equal(one.json.hasMore, true);
    assert.equal((await call("GET", "/api/admin/players?q=a&q=b", { who: "staff" })).status, 400);
    assert.equal((await call("GET", "/api/admin/players?q[$ne]=x", { who: "staff" })).status, 200, "an operator-style key is not read as a search (it is ignored)");
    assert.equal((await call("GET", "/api/admin/players?q[$ne]=x", { who: "staff" })).json.total, 3);
    assert.equal((await call("GET", `/api/admin/players?q=${"a".repeat(61)}`, { who: "staff" })).status, 400);
});

test("search: every list reply is limited to the fields a screen needs (no google id, picture, notes or reason)", async () => {
    const r = await call("GET", "/api/admin/players", { who: "owner" });
    for (const p of r.json.players) assert.deepEqual(Object.keys(p).sort(), ["blocked", "blockedAt", "contactHidden", "email", "id", "lastVisitedAt", "name", "phone", "registeredAt", "signedUpWithGoogle"]);
    assert.equal(r.text.includes("Abusive"), false, "the block reason is not in the list");
});

test("search and profile need an admin login and the players.view permission", async () => {
    assert.equal((await call("GET", "/api/admin/players")).status, 401);
    assert.equal((await call("GET", `/api/admin/players/${id(1)}`)).status, 401);
});

// ---------------------------------------------------------------- profile
test("profile (owner): full details, bookings matched by number (any old spelling), payment status, registrations, add-ons, community, notes, block reason", async () => {
    const r = await call("GET", `/api/admin/players/${id(1)}`, { who: "owner" });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.player.phone, PHONE_A);
    assert.equal(r.json.player.email, "asha.kumar@example.test");
    assert.equal(r.json.player.blocked, false);
    assert.deepEqual(r.json.permissions, { seeContact: true, notes: true, block: true });
    assert.equal(r.json.bookings.total, 3, "includes the one stored as +91...");
    assert.equal(r.json.bookings.cancelled, 1);
    const confirmed = r.json.bookings.recent.find((b) => b.id === id(11));
    assert.equal(confirmed.turf.name, "Green Turf");
    assert.equal(confirmed.payment.status, "Partially paid");
    assert.equal(confirmed.payment.amountPaid, 300);
    assert.equal(confirmed.payment.amountPending, 500);
    assert.equal(r.json.bookings.totalBooked, 1800, "cancelled bookings are not counted");
    assert.equal(r.json.registrations.recent[0].event, "Winter Cup");
    assert.equal(r.json.addonOrders.recent[0].total, 1500);
    assert.deepEqual([r.json.community.posts, r.json.community.gamesHosted], [1, 1]);
    assert.deepEqual(r.json.player.notes, []);
    assert.equal(r.text.includes("9333333333"), false, "a teammate's number from a split payment is never in a player's profile");
});

test("profile (staff): phone and e-mail hidden, payment status still shown, no notes, no block reason, no money totals", async () => {
    const r = await call("GET", `/api/admin/players/${id(1)}`, { who: "staff" });
    assert.equal(r.status, 200);
    assert.equal(r.json.player.phone, "******3210");
    assert.equal(r.json.player.email, "a***@example.test");
    assert.equal(r.json.player.contactHidden, true);
    assert.deepEqual(r.json.permissions, { seeContact: false, notes: false, block: false });
    assert.equal("notes" in r.json.player, false);
    assert.equal(r.json.bookings.recent.find((b) => b.id === id(11)).payment.status, "Partially paid", "front-desk payment status is kept");
    assert.equal(r.json.bookings.totalBooked, null);
    assert.equal(r.json.bookings.financialsHidden, true);
    assert.equal(r.json.addonOrders.recent[0].total, null);
    assert.equal(r.text.includes(PHONE_A), false);
    assert.equal(r.text.includes("asha.kumar@example.test"), false);
    const blocked = await call("GET", `/api/admin/players/${id(3)}`, { who: "staff" });
    assert.equal(blocked.json.player.blocked, true, "staff can see that a player is blocked");
    assert.equal(blocked.text.includes("Abusive"), false, "but not why");
    assert.equal(blocked.text.includes("owner@example.test"), false);
    const ownerView = await call("GET", `/api/admin/players/${id(3)}`, { who: "manager" });
    assert.equal(ownerView.json.player.blockedReason, "Abusive on chat");
    assert.equal(ownerView.json.player.blockedBy, "owner@example.test");
});

test("profile: unknown or malformed id is 404; a profile view is written to the activity log without any phone number", async () => {
    assert.equal((await call("GET", `/api/admin/players/${id(77)}`, { who: "owner" })).status, 404);
    for (const bad of ["abc", "123", "{}", "%24ne", `${"z".repeat(24)}`]) assert.equal((await call("GET", `/api/admin/players/${bad}`, { who: "owner" })).status, 404, bad);
    lines.length = 0;
    await call("GET", `/api/admin/players/${id(1)}`, { who: "staff" });
    await call("GET", "/api/admin/players?q=9876543210", { who: "staff" });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(lines.map((l) => [l.action, l.outcome, l.adminRole]), [["players.view", "success", "staff"], ["players.view", "success", "staff"]]);
    assert.equal(lines[0].targets.id, id(1));
    assert.equal(JSON.stringify(lines).includes("9876543210"), false, "what was searched for is never kept");
});

// ---------------------------------------------------------------- notes
test("notes: owner and manager add private notes, staff cannot; notes are trimmed, validated, capped, and only ever added", async () => {
    for (const who of ["staff"]) {
        assert.equal((await call("POST", `/api/admin/players/${id(1)}/notes`, { who, body: { text: "hello there" } })).status, 403);
    }
    assert.equal((await call("POST", `/api/admin/players/${id(1)}/notes`, { body: { text: "x" } })).status, 401);
    const r = await call("POST", `/api/admin/players/${id(1)}/notes`, { who: "manager", body: { text: "  Prefers the evening   slots.\n\n\n\nCalls ahead.  " } });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.note.text, "Prefers the evening slots.\n\nCalls ahead.");
    assert.equal(r.json.note.by, "manager@example.test");
    await call("POST", `/api/admin/players/${id(1)}/notes`, { who: "owner", body: { text: "Second note" } });
    const profile = await call("GET", `/api/admin/players/${id(1)}`, { who: "owner" });
    assert.deepEqual(profile.json.player.notes.map((n) => n.text), ["Second note", "Prefers the evening slots.\n\nCalls ahead."], "newest first");
    assert.equal(profile.json.player.notesCount, 2);
    for (const body of [{}, { text: "" }, { text: "x" }, { text: 5 }, { text: ["a", "b"] }, { text: { $gt: "" } }, { text: "   " }]) {
        const bad = await call("POST", `/api/admin/players/${id(1)}/notes`, { who: "owner", body });
        assert.equal(bad.status, 400, JSON.stringify(body));
        assert.equal(bad.json.code, "INVALID_NOTE");
    }
    const long = await call("POST", `/api/admin/players/${id(1)}/notes`, { who: "owner", body: { text: "a".repeat(900) } });
    assert.equal(long.json.note.text.length, 500);
    assert.equal((await call("POST", `/api/admin/players/${id(77)}/notes`, { who: "owner", body: { text: "hello" } })).status, 404);
    // no way to edit or remove a note
    for (const [method, url] of [["PUT", `/api/admin/players/${id(1)}/notes/n1`], ["DELETE", `/api/admin/players/${id(1)}/notes/n1`], ["PUT", `/api/admin/players/${id(1)}`], ["DELETE", `/api/admin/players/${id(1)}`], ["PUT", `/api/admin/players/${id(1)}/notes`]]) {
        assert.equal((await call(method, url, { who: "owner", body: { text: "changed" } })).status, 404, `${method} ${url}`);
    }
    assert.equal(stores.visitors[0].adminNotes.length, 3);
});

test("notes: at most 200 per player", async () => {
    stores.visitors[1].adminNotes = Array.from({ length: 200 }, (_, i) => ({ _id: `n${i}`, text: "x", at: new Date() }));
    const r = await call("POST", `/api/admin/players/${id(2)}/notes`, { who: "owner", body: { text: "one too many" } });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, "NOTES_FULL");
});

// ---------------------------------------------------------------- block / unblock
test("block: owner and manager block with a reason, staff cannot; the reply says existing bookings are not changed; a system note is kept", async () => {
    assert.equal((await call("POST", `/api/admin/players/${id(2)}/block`, { who: "staff", body: { reason: "Did not turn up" } })).status, 403);
    assert.equal((await call("POST", `/api/admin/players/${id(2)}/block`, { body: { reason: "Did not turn up" } })).status, 401);
    assert.equal(stores.visitors[1].blockedAt, undefined);
    const bookingsBefore = JSON.stringify(stores.bookings);
    const r = await call("POST", `/api/admin/players/${id(2)}/block`, { who: "manager", body: { reason: "  Repeated no-shows  " } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.player.blocked, true);
    assert.equal(r.json.player.blockedReason, "Repeated no-shows");
    assert.match(r.json.message, /Existing bookings are not changed/);
    assert.equal(JSON.stringify(stores.bookings), bookingsBefore, "no booking was touched");
    assert.equal(stores.visitors[1].blockedBy.email, "manager@example.test");
    assert.deepEqual(stores.visitors[1].adminNotes.map((n) => [n.text, n.system]), [["Blocked: Repeated no-shows", true]]);
    // asking again changes nothing
    const again = await call("POST", `/api/admin/players/${id(2)}/block`, { who: "owner", body: { reason: "Different reason" } });
    assert.equal(again.status, 200);
    assert.equal(stores.visitors[1].blockedReason, "Repeated no-shows");
    assert.equal(stores.visitors[1].adminNotes.length, 1);
    assert.equal(stores.visitors[1].blockedBy.email, "manager@example.test");
});

test("block: a reason is required; bad ids and unknown players are 404; nothing is changed by refused requests", async () => {
    for (const body of [{}, { reason: "" }, { reason: "ab" }, { reason: 7 }, { reason: ["x"] }, { reason: "  " }]) {
        const r = await call("POST", `/api/admin/players/${id(2)}/block`, { who: "owner", body });
        assert.equal(r.status, 400, JSON.stringify(body));
        assert.equal(r.json.code, "INVALID_REASON");
    }
    assert.equal((await call("POST", `/api/admin/players/${id(88)}/block`, { who: "owner", body: { reason: "valid reason" } })).status, 404);
    assert.equal((await call("POST", "/api/admin/players/nope/block", { who: "owner", body: { reason: "valid reason" } })).status, 404);
    assert.equal(stores.visitors[1].blockedAt, undefined);
});

test("unblock: owner and manager only; clears the block and the reason, keeps a system note; repeating is harmless", async () => {
    assert.equal((await call("POST", `/api/admin/players/${id(3)}/unblock`, { who: "staff" })).status, 403);
    assert.equal(stores.visitors[2].blockedReason, "Abusive on chat");
    const r = await call("POST", `/api/admin/players/${id(3)}/unblock`, { who: "owner", body: { reason: "Apologised" } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.player.blocked, false);
    assert.equal(stores.visitors[2].blockedAt, null);
    assert.equal("blockedReason" in stores.visitors[2], false);
    assert.equal(stores.visitors[2].adminNotes[0].text, "Unblocked: Apologised");
    const again = await call("POST", `/api/admin/players/${id(3)}/unblock`, { who: "owner" });
    assert.equal(again.status, 200);
    assert.equal(stores.visitors[2].adminNotes.length, 1, "no extra note for a repeat");
    assert.equal((await call("POST", `/api/admin/players/${id(88)}/unblock`, { who: "owner" })).status, 404);
});

test("activity log: notes, blocks and unblocks are recorded with who did it and to whom, in fixed wording, never the typed text", async () => {
    lines.length = 0;
    await call("POST", `/api/admin/players/${id(1)}/notes`, { who: "manager", body: { text: "SECRET-NOTE-TEXT" } });
    await call("POST", `/api/admin/players/${id(2)}/block`, { who: "owner", body: { reason: "SECRET-REASON-TEXT" } });
    await call("POST", `/api/admin/players/${id(2)}/unblock`, { who: "owner", body: { reason: "SECRET-UNBLOCK-TEXT" } });
    await call("POST", `/api/admin/players/${id(2)}/block`, { who: "staff", body: { reason: "SECRET-REASON-TEXT" } });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(lines.map((l) => [l.action, l.outcome, l.adminRole, l.detail || ""]), [
        ["players.notes", "success", "manager", "note added"],
        ["players.block", "success", "owner", "player blocked"],
        ["players.block", "success", "owner", "player unblocked"],
        ["players.block", "denied", "staff", ""]
    ]);
    assert.deepEqual(lines.slice(0, 3).map((l) => l.targets.id), [id(1), id(2), id(2)]);
    assert.deepEqual(lines.slice(0, 3).map((l) => l.targets.player), [id(1), id(2), id(2)]);
    const text = JSON.stringify(lines);
    for (const secret of ["SECRET-NOTE-TEXT", "SECRET-REASON-TEXT", "SECRET-UNBLOCK-TEXT", PHONE_B, PHONE_A]) assert.equal(text.includes(secret), false, secret);
});

// ---------------------------------------------------------------- the older lists
test("older lists: GET /api/visitors hides phone numbers from staff and flags blocked players; owners and managers see them", async () => {
    const s = await call("GET", "/api/visitors", { who: "staff" });
    assert.equal(s.status, 200);
    assert.equal(s.json.contactHidden, true);
    assert.equal(s.text.includes(PHONE_A), false);
    assert.ok(s.json.visitors.every((v) => /^\*+\d{4}$/.test(v.phone)));
    assert.deepEqual(s.json.visitors.filter((v) => v.blocked).map((v) => v.name), ["Chitra (Test) Devi"]);
    const o = await call("GET", "/api/visitors", { who: "manager" });
    assert.deepEqual(o.json.visitors.map((v) => v.phone).sort(), [PHONE_A, PHONE_B, PHONE_C].sort());
    assert.equal(o.json.contactHidden, false);
});

test("older lists: GET /api/users hides phone and e-mail from staff, shows them to owners; optional paging; same reply shape without it", async () => {
    const User = require("../models/User");
    const people = Array.from({ length: 5 }, (_, i) => ({ _id: id(60 + i), name: `User ${i}`, email: `user${i}@example.test`, phone: `90000000${10 + i}`, createdAt: new Date(when - i * 1000) }));
    User.find = () => chain(() => people);
    User.countDocuments = async () => people.length;
    User.findById = (uid) => Promise.resolve(people.find((p) => p._id === uid) || null);
    const staffAll = await call("GET", "/api/users", { who: "staff" });
    assert.equal(Array.isArray(staffAll.json), true);
    assert.equal(staffAll.json.length, 5);
    assert.equal(staffAll.text.includes("user0@example.test"), false);
    assert.equal(staffAll.json[0].phone, "******0010");
    assert.equal(staffAll.json[0].email, "u***@example.test");
    const ownerAll = await call("GET", "/api/users", { who: "owner" });
    assert.equal(ownerAll.json[0].phone, "9000000010");
    const page = await call("GET", "/api/users?limit=2&page=2", { who: "owner" });
    assert.equal(page.json.length, 2);
    assert.equal(page.headers.get("x-total-count"), "5");
    assert.equal((await call("GET", `/api/users/${id(60)}`, { who: "staff" })).json.phone, "******0010");
    assert.equal((await call("GET", `/api/users/${id(60)}`, { who: "manager" })).json.phone, "9000000010");
});

// ---------------------------------------------------------------- the block is enforced where players create things
test("block enforcement: the check refuses only a blocked number, with its own error code; unusable numbers are left to the route", async () => {
    const previous = playerBlock.setLookup(async (phone) => stores.visitors.some((v) => v.phone === phone && isDate(v.blockedAt)));
    try {
        assert.equal(await playerBlock.isBlocked(PHONE_C), true);
        assert.equal(await playerBlock.isBlocked("+91 90000 00003"), true, "any way of writing the number");
        assert.equal(await playerBlock.isBlocked(PHONE_A), false);
        assert.equal(await playerBlock.isBlocked("12345"), false);
        assert.equal(await playerBlock.isBlocked(undefined), false);
        const sent = [];
        const res = { status(code) { sent.push(code); return this; }, json(body) { sent.push(body); return this; } };
        assert.equal(await playerBlock.refuse(res, PHONE_A, "booking"), false);
        assert.equal(sent.length, 0);
        assert.equal(await playerBlock.refuse(res, PHONE_C, "booking"), true);
        assert.equal(sent[0], 403);
        assert.equal(sent[1].code, "PLAYER_BLOCKED");
        assert.match(sent[1].message, /new bookings/);
    } finally {
        playerBlock.setLookup(previous);
    }
});

test("block enforcement: a blocked number cannot post, comment, chat, start a game, join a game or register a team; others can", async () => {
    const previous = playerBlock.setLookup(async (phone) => phone === PHONE_C);
    const app = express();
    app.use(express.json());
    app.use("/api/community", require("../routes/communityRoutes"));
    app.use("/api/players", require("../routes/playerRoutes"));
    app.use("/api/chat", require("../routes/chatRoutes"));
    app.use("/api/registrations", require("../routes/registrationRoutes"));
    const srv = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    const url = `http://127.0.0.1:${srv.address().port}`;
    const post = async (path, body) => { const r = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => ({})) }; };
    try {
        const blocked = [
            ["/api/community/posts", { name: "Chitra", phone: PHONE_C, text: "hello everyone", sport: "Cricket" }, "post"],
            [`/api/community/posts/${id(41)}/comments`, { name: "Chitra", phone: PHONE_C, text: "nice" }, "post"],
            ["/api/chat/general/messages", { name: "Chitra", phone: PHONE_C, text: "hi all" }, "post"],
            ["/api/players", { name: "Chitra", phone: PHONE_C, sport: "Cricket", time: "6:00 PM", playersNeeded: 4, date: new Date(Date.now() + 86400000).toISOString() }, "post"],
            [`/api/players/${id(51)}/join`, { name: "Chitra", phone: PHONE_C }, "post"],
            ["/api/registrations", { event: id(80), teamName: "Team C", captainName: "Chitra", captainEmail: "c@example.test", captainPhone: PHONE_C, teamSize: 5 }, "registration"]
        ];
        for (const [path, body] of blocked) {
            const r = await post(path, body);
            assert.equal(r.status, 403, path);
            assert.equal(r.json.code, "PLAYER_BLOCKED", path);
        }
        // a number that is not blocked gets past the block check (it then meets the route's own rules or database: not a 403 PLAYER_BLOCKED)
        Registration.create = async () => { throw new Error("stop here"); };
        const Event = require("../models/Event");
        Event.findById = async () => null;
        for (const [path, body] of blocked) {
            const ok = await post(path, { ...body, phone: PHONE_A, captainPhone: PHONE_A });
            assert.notEqual(ok.json.code, "PLAYER_BLOCKED", path);
        }
    } finally {
        playerBlock.setLookup(previous);
        await new Promise((r) => srv.close(r));
    }
});
