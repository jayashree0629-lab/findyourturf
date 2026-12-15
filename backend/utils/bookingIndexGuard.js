"use strict";

// Start-up guard for the "one active booking per slot" database index (P2).
//
// What it does, in this order, every time the server starts:
//   1. Reads the indexes of the bookings collection.
//   2. If an index on slotKey already exists it is only CHECKED (must be unique and partial). A wrong one is never
//      changed or dropped: booking is paused and a clear error is logged.
//   3. If it is missing, it looks for existing conflicts first (two bookings holding the same slot key). Conflicts stop
//      here, with the number of clashing slots (no personal data). No booking is deleted or changed to make the index fit.
//   4. Otherwise it creates the index, then reads the indexes again to verify it really exists.
// Until the index is verified, creating a booking answers 503 "paused" (looking at turfs, scores, cancelling and the
// admin site keep working). If anything fails it tries again every minute, so fixing the cause (for example creating the
// index by hand in Atlas) switches booking back on without a restart.
//
// Nothing here ever prints a connection string, password or booking data.

const INDEX_NAME = "unique_active_slot";
const KEY = Object.freeze({ slotKey: 1 });
const PARTIAL = Object.freeze({ slotKey: Object.freeze({ $type: "string" }) });
const HELPER_KEY = Object.freeze({ turf: 1, bookingDate: 1, startTime: 1 });
const MAX_TIME_MS = 20000;
const RETRY_MS = 60000;

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isOnlySlotKey = (index) => index && index.key && sameJson(index.key, KEY);

function reason(error) {
    // Driver messages can include the address of the database; keep only the first sentence and strip anything URL-like.
    const text = String((error && (error.codeName || error.message)) || error || "unknown error");
    return text.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[address hidden]").split("\n")[0].slice(0, 200);
}

const isMissingCollection = (error) => !!error && (error.code === 26 || /ns does not exist|NamespaceNotFound/i.test(String(error.message || "")));

function describeValid(index) {
    return !!index && index.unique === true && sameJson(index.partialFilterExpression, PARTIAL);
}

// collection: anything with indexes(), aggregate(pipeline, options).toArray(), createIndex(key, options).
async function ensureSlotIndex(collection) {
    let existing;
    try {
        existing = await collection.indexes();
    } catch (error) {
        if (isMissingCollection(error)) existing = [];
        else {
            return {
                ok: false, state: "cannot-read",
                message: `Could not read the list of database indexes (${reason(error)}). The database user may not be allowed to list indexes. Booking is paused.`
            };
        }
    }

    const found = existing.find(isOnlySlotKey);
    if (found) {
        if (describeValid(found)) return { ok: true, state: "present", name: found.name };
        return {
            ok: false, state: "wrong-definition",
            message: `An index on slotKey named "${found.name}" exists but is not both unique and partial (type string). It was left unchanged. Booking is paused until it is replaced by the correct "${INDEX_NAME}" index.`
        };
    }

    // Conflicts first: two active bookings holding the same slot key would make the unique index impossible.
    let clashes;
    try {
        clashes = await collection
            .aggregate(
                [
                    { $match: { slotKey: { $type: "string" } } },
                    { $group: { _id: "$slotKey", n: { $sum: 1 } } },
                    { $match: { n: { $gt: 1 } } },
                    { $limit: 50 }
                ],
                { maxTimeMS: MAX_TIME_MS }
            )
            .toArray();
    } catch (error) {
        if (!isMissingCollection(error)) {
            return { ok: false, state: "cannot-check", message: `Could not check existing bookings for conflicts (${reason(error)}). The index was not created. Booking is paused.` };
        }
        clashes = [];
    }
    if (clashes.length > 0) {
        return {
            ok: false, state: "conflicts", conflicts: clashes.length,
            message: `${clashes.length >= 50 ? "50 or more" : clashes.length} slot(s) are held by more than one booking, so the unique index cannot be created. No booking was changed. Resolve the clashing bookings (cancel one of each pair in the admin site), then booking switches back on within a minute.`
        };
    }

    try {
        await collection.createIndex(KEY, { name: INDEX_NAME, unique: true, partialFilterExpression: PARTIAL, maxTimeMS: MAX_TIME_MS });
    } catch (error) {
        return {
            ok: false, state: "create-failed",
            message: `The unique index "${INDEX_NAME}" could not be created (${reason(error)}). The database user may not be allowed to create indexes. Create it by hand (see backend/docs/booking-index.md). Booking is paused.`
        };
    }

    // Verify: do not trust that createIndex returned; read it back.
    try {
        const after = (await collection.indexes()).find(isOnlySlotKey);
        if (describeValid(after)) return { ok: true, state: "created", name: after.name };
        return { ok: false, state: "not-verified", message: `The index "${INDEX_NAME}" was created but could not be verified afterwards. Booking is paused.` };
    } catch (error) {
        return { ok: false, state: "not-verified", message: `The index "${INDEX_NAME}" was created but could not be verified (${reason(error)}). Booking is paused.` };
    }
}

// The search helper index is only for speed; a failure here never pauses booking.
async function ensureHelperIndex(collection) {
    try {
        const existing = await collection.indexes().catch((e) => (isMissingCollection(e) ? [] : Promise.reject(e)));
        if (existing.some((i) => i.key && sameJson(i.key, HELPER_KEY))) return;
        await collection.createIndex(HELPER_KEY, { maxTimeMS: MAX_TIME_MS });
    } catch {
        /* optional */
    }
}

// The guard also lets the test launcher skip the check, but ONLY when it says it is a test (FYT_TEST_MODE=1).
// It is also ignored on a production host (NODE_ENV=production or Render), so it can never switch the check off there.
const skippedForTests = (env) =>
    String(env.BOOKING_INDEX_GUARD || "").toLowerCase() === "off" && env.FYT_TEST_MODE === "1" && env.NODE_ENV !== "production" && !env.RENDER;

function createBookingIndexGuard({ getCollection, env = process.env, log = console, retryMs = RETRY_MS } = {}) {
    const state = { ready: false, state: "starting", message: "Checking the booking safety index.", checkedAt: null };
    let timer = null;

    async function check() {
        let result;
        if (skippedForTests(env)) {
            result = { ok: true, state: "skipped-for-test" };
        } else {
            try {
                result = await ensureSlotIndex(getCollection());
                if (result.ok) await ensureHelperIndex(getCollection());
            } catch (error) {
                result = { ok: false, state: "error", message: `Unexpected error while checking the booking index (${reason(error)}). Booking is paused.` };
            }
        }
        const wasReady = state.ready;
        state.ready = !!result.ok;
        state.state = result.state;
        state.message = result.ok ? `Booking safety index "${INDEX_NAME}" is in place (${result.state}).` : result.message;
        state.checkedAt = new Date();
        if (result.ok) {
            if (!wasReady) log.log(`✅ Booking safety index "${INDEX_NAME}": ${result.state}. Booking is enabled.`);
        } else {
            log.error(`❌ BOOKING PAUSED: ${state.message}`);
        }
        return state;
    }

    return {
        isReady: () => state.ready,
        status: () => ({ ...state }),
        // Runs the check now; if it fails, keeps trying every minute until it passes. Never throws.
        async start() {
            await check();
            if (!state.ready && !timer) {
                timer = setInterval(async () => {
                    await check();
                    if (state.ready) { clearInterval(timer); timer = null; }
                }, retryMs);
                timer.unref();
            }
            return state;
        },
        stop() { if (timer) { clearInterval(timer); timer = null; } }
    };
}

// Express middleware: booking creation waits for the guard. Without a guard (unit tests) it lets everything through.
function requireBookingReady(req, res, next) {
    const guard = req.app && typeof req.app.get === "function" ? req.app.get("bookingGuard") : null;
    if (!guard || guard.isReady()) return next();
    res.set("Retry-After", "60");
    return res.status(503).json({
        message: "Online booking is paused for a moment while we check our safety settings. Please try again shortly, or contact the venue.",
        code: "BOOKING_PAUSED"
    });
}

module.exports = { INDEX_NAME, ensureSlotIndex, createBookingIndexGuard, requireBookingReady, skippedForTests };
