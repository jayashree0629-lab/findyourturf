"use strict";
// A small in-memory stand-in for the Event and Registration collections, used only by the offline tests. It understands the
// filters and update operators that the registration, event and seat code uses, and each single operation is atomic (like one
// database operation), so "two people at the same moment" tests are meaningful. Everything stored is made-up test data.

const mongoose = require("mongoose");
const Event = require("../../models/Event");
const Registration = require("../../models/Registration");

let counter = 0;
const nextId = () => `5f${String(++counter).padStart(22, "0")}`;

const isDate = (v) => v instanceof Date;
const isOp = (obj) => obj && typeof obj === "object" && !isDate(obj) && !(obj instanceof RegExp) && Object.keys(obj).some((k) => k.startsWith("$"));
const plain = (v) => (v && typeof v === "object" && typeof v.toHexString === "function" ? v.toHexString() : v);
const norm = (v) => (isDate(v) ? v.getTime() : plain(v));
const same = (a, b) => norm(a) === norm(b);

// every value found at a dotted path (arrays are walked)
function valuesAt(row, path) {
    let current = [row];
    for (const part of path.split(".")) {
        const next = [];
        for (const item of current) {
            if (item === undefined || item === null) continue;
            const value = item[part];
            if (Array.isArray(value)) next.push(...value);
            else next.push(value);
        }
        current = next;
    }
    return current;
}

function condition(values, spec) {
    if (spec instanceof RegExp) return values.some((v) => typeof v === "string" && spec.test(v));
    if (isOp(spec)) {
        return Object.entries(spec).every(([op, arg]) => {
            switch (op) {
                case "$in": return values.some((v) => arg.some((a) => (a instanceof RegExp ? typeof v === "string" && a.test(v) : same(v, a))));
                case "$nin": return !values.some((v) => arg.some((a) => same(v, a)));
                case "$ne": return !values.some((v) => same(v, arg));
                case "$lt": return values.some((v) => v !== undefined && v !== null && norm(v) < norm(arg));
                case "$lte": return values.some((v) => v !== undefined && v !== null && norm(v) <= norm(arg));
                case "$gt": return values.some((v) => v !== undefined && v !== null && norm(v) > norm(arg));
                case "$gte": return values.some((v) => v !== undefined && v !== null && norm(v) >= norm(arg));
                case "$exists": return values.some((v) => v !== undefined) === arg;
                case "$type": return values.some((v) => isDate(v));
                case "$not": return !condition(values, arg);
                default: throw new Error(`stand-in does not know ${op}`);
            }
        });
    }
    if (spec === null) return values.length === 0 || values.every((v) => v === undefined || v === null);
    return values.some((v) => same(v, spec));
}

function matches(row, filter = {}) {
    return Object.entries(filter).every(([key, spec]) => {
        if (key === "$or") return spec.some((f) => matches(row, f));
        if (key === "$and") return spec.every((f) => matches(row, f));
        return condition(valuesAt(row, key), spec);
    });
}

function applyUpdate(row, update) {
    const ops = Object.keys(update).some((k) => k.startsWith("$")) ? update : { $set: update };
    for (const [op, body] of Object.entries(ops)) {
        for (const [key, value] of Object.entries(body)) {
            if (op === "$set") row[key] = value;
            else if (op === "$unset") delete row[key];
            else if (op === "$inc") row[key] = (Number(row[key]) || 0) + value;
            else if (op === "$push") row[key] = [...(row[key] || []), deepPlain(value)];
            else if (op === "$addToSet") row[key] = (row[key] || []).some((x) => String(x) === String(value)) ? row[key] : [...(row[key] || []), deepPlain(value)];
            else if (op === "$pop") row[key] = (row[key] || []).slice(0, value === 1 ? -1 : undefined);
            else throw new Error(`stand-in does not know ${op}`);
        }
    }
}

// A deep copy where ids become plain strings (structuredClone would strip the ObjectId methods).
function deepPlain(value) {
    if (value === null || value === undefined) return value;
    if (typeof value.toHexString === "function") return value.toHexString();
    if (isDate(value)) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(deepPlain);
    if (typeof value === "object") {
        const out = {};
        for (const [k, v] of Object.entries(value)) if (k !== "__v") out[k] = deepPlain(v);
        return out;
    }
    return value;
}
const clone = (row) => {
    const out = deepPlain(row);
    Object.defineProperty(out, "toObject", { value: () => deepPlain(row), enumerable: false });
    return out;
};

// ---- a small aggregation engine: $match, $unwind, $sort, $skip, $limit, $project (top-level), $group ($sum), $facet
const firstAt = (row, path) => valuesAt(row, path)[0];
function evalExpr(expr, doc) {
    if (typeof expr === "string" && expr.startsWith("$")) return firstAt(doc, expr.slice(1));
    if (expr && typeof expr === "object" && expr.$dateToString) {
        const { date, timezone } = expr.$dateToString;
        const at = evalExpr(date, doc);
        if (!isDate(at)) return null;
        if (timezone !== "Asia/Kolkata") throw new Error("stand-in only knows Asia/Kolkata");
        return new Date(at.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
    }
    if (expr && typeof expr === "object" && !isDate(expr)) return Object.fromEntries(Object.entries(expr).map(([k, v]) => [k, evalExpr(v, doc)]));
    return expr;
}
function runPipeline(rows, pipeline) {
    let docs = rows.map(deepPlain);
    for (const stage of pipeline) {
        const [op, arg] = Object.entries(stage)[0];
        if (op === "$match") docs = docs.filter((d) => matches(d, arg));
        else if (op === "$unwind") {
            const field = arg.replace(/^\$/, "");
            docs = docs.flatMap((d) => (d[field] || []).map((item) => ({ ...d, [field]: item })));
        } else if (op === "$sort") {
            const entries = Object.entries(arg);
            docs = [...docs].sort((a, b) => {
                for (const [k, dir] of entries) {
                    const x = norm(firstAt(a, k)) ?? 0, y = norm(firstAt(b, k)) ?? 0;
                    if (x < y) return -1 * dir;
                    if (x > y) return 1 * dir;
                }
                return 0;
            });
        } else if (op === "$skip") docs = docs.slice(arg);
        else if (op === "$limit") docs = docs.slice(0, arg);
        else if (op === "$project") docs = docs.map((d) => Object.fromEntries([["_id", d._id], ...Object.keys(arg).filter((k) => arg[k]).map((k) => [k, d[k]])]));
        else if (op === "$group") {
            const groups = new Map();
            for (const d of docs) {
                const id = evalExpr(arg._id, d);
                const key = JSON.stringify(id);
                const g = groups.get(key) || { _id: id };
                for (const [field, acc] of Object.entries(arg)) {
                    if (field === "_id") continue;
                    const add = typeof acc.$sum === "number" ? acc.$sum : Number(evalExpr(acc.$sum, d)) || 0;
                    g[field] = (g[field] || 0) + add;
                }
                groups.set(key, g);
            }
            docs = [...groups.values()];
        } else if (op === "$facet") docs = [Object.fromEntries(Object.entries(arg).map(([name, sub]) => [name, runPipeline(docs, sub)]))];
        else throw new Error(`stand-in does not know ${op}`);
    }
    return docs;
}

function install(extra = {}) {
    const store = { events: [], registrations: [], audit: [] };

    function query(source, filter, { one = false, populate = false } = {}) {
        const q = { _sort: null, _skip: 0, _limit: Infinity, _select: null };
        q.select = (s) => { q._select = s; return q; };
        q.populate = () => { populate = true; return q; };
        q.lean = () => q;
        q.sort = (s) => { q._sort = s; return q; };
        q.skip = (n) => { q._skip = n; return q; };
        q.limit = (n) => { q._limit = n; return q; };
        q.then = (ok, bad) => Promise.resolve().then(() => {
            let rows = store[source].filter((r) => matches(r, filter));
            if (q._sort) {
                const entries = Object.entries(q._sort);
                rows = [...rows].sort((a, b) => {
                    for (const [k, dir] of entries) {
                        const x = norm(a[k]) ?? 0, y = norm(b[k]) ?? 0;
                        if (x < y) return -1 * dir;
                        if (x > y) return 1 * dir;
                    }
                    return 0;
                });
            }
            rows = rows.slice(q._skip, q._skip + q._limit).map(clone);
            if (populate && source === "registrations") {
                rows = rows.map((r) => { const e = store.events.find((x) => same(x._id, r.event)); return e ? { ...r, event: clone(e) } : r; });
            }
            return one ? rows[0] || null : rows;
        }).then(ok, bad);
        return q;
    }

    function attach(Model, name) {
        Model.find = (filter) => query(name, filter);
        Model.findOne = (filter) => query(name, filter, { one: true });
        Model.findById = (id) => query(name, { _id: id }, { one: true });
        Model.countDocuments = async (filter) => store[name].filter((r) => matches(r, filter)).length;
        Model.updateOne = async (filter, update) => {
            const row = store[name].find((r) => matches(r, filter));
            if (!row) return { matchedCount: 0, modifiedCount: 0 };
            applyUpdate(row, update);
            return { matchedCount: 1, modifiedCount: 1 };
        };
        Model.updateMany = async (filter, update) => {
            let matched = 0; let modified = 0;
            for (const row of store[name].filter((r) => matches(r, filter))) {
                const before = JSON.stringify(row);
                applyUpdate(row, update);
                matched += 1;
                if (JSON.stringify(row) !== before) modified += 1;
            }
            return { matchedCount: matched, modifiedCount: modified };
        };
        Model.findOneAndUpdate = async (filter, update, options = {}) => {
            const row = store[name].find((r) => matches(r, filter));
            if (!row) return null;
            const before = clone(row);
            applyUpdate(row, update);
            return options.new ? clone(row) : before;
        };
        Model.deleteOne = async (filter) => {
            const index = store[name].findIndex((r) => matches(r, filter));
            if (index >= 0) store[name].splice(index, 1);
            return { deletedCount: index >= 0 ? 1 : 0 };
        };
        Model.findByIdAndDelete = async (id) => {
            const index = store[name].findIndex((r) => same(r._id, id));
            return index >= 0 ? clone(store[name].splice(index, 1)[0]) : null;
        };
        Model.create = async (doc) => {
            const real = new Model({ ...doc, _id: new mongoose.Types.ObjectId(nextId()) });
            await real.validate(); // the real schema rules still apply
            store[name].push(deepPlain(real.toObject()));
            return real;
        };
    }
    attach(Event, "events");
    attach(Registration, "registrations");
    // more collections: plain rows inserted with store.insert(name, fields)
    for (const [name, Model] of Object.entries(extra)) {
        store[name] = [];
        attach(Model, name);
        Model.aggregate = async (pipeline) => runPipeline(store[name], pipeline);
    }
    store.insert = (name, fields = {}) => {
        const row = deepPlain({ _id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...fields });
        if (!row._id || typeof row._id !== "string") row._id = nextId();
        store[name].push(row);
        return String(row._id);
    };
    store.byId = (name, id) => store[name].find((r) => same(r._id, id));
    store.addEvent = (fields = {}) => {
        const real = new Event({ eventName: "Test Cup", sport: "Cricket", eventDate: new Date("2030-01-01"), teamSize: "5", location: "Test Ground", maxTeams: 4, entryFee: 1000, status: "Upcoming", ...fields, _id: new mongoose.Types.ObjectId(nextId()) });
        const row = deepPlain(real.toObject());
        store.events.push(row);
        return String(row._id);
    };
    store.addRegistration = (eventId, fields = {}) => {
        const real = new Registration({ event: eventId, teamName: `Team ${counter}`, captainName: "Test Captain", captainEmail: "c@example.test", captainPhone: `90000${String(counter).padStart(5, "0")}`, teamSize: 5, status: "Pending", ...fields, _id: new mongoose.Types.ObjectId(nextId()) });
        const row = deepPlain(real.toObject());
        store.registrations.push(row);
        return String(row._id);
    };
    store.event = (id) => store.events.find((e) => same(e._id, id));
    store.reg = (id) => store.registrations.find((r) => same(r._id, id));
    return store;
}

module.exports = { install, matches, nextId };
