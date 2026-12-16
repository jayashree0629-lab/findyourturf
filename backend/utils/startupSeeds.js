"use strict";

// The turf and add-on seed scripts (config/seedTurfs.js, config/seedAddons.js) write to the database every time the
// server starts: they can set statuses, overwrite a venue's weather location, delete exact-duplicate turf rows that
// have no bookings, and re-create any listed venue or add-on that an admin removed or renamed.
//
// They therefore run ONLY when STARTUP_SEEDS=on is set on purpose (for example when filling a brand-new empty
// database). Left unset, or set to anything else, the server starts without touching turfs or add-ons.
// (The first-owner seed has its own safety rules and only ever acts on a database with no admin at all.)

function startupSeedsEnabled(env = process.env) {
    return String(env.STARTUP_SEEDS || "").trim().toLowerCase() === "on";
}

module.exports = { startupSeedsEnabled };
