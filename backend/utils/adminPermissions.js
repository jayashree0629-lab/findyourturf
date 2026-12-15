"use strict";

// WHO MAY DO WHAT in the admin area. This one table is the only place that says so.
//
// Every admin route asks for a permission NAME (for example "payments.refund"); it never asks for a role. The
// middleware in middleware/requirePermission.js looks the signed-in admin's role up here. A test
// (tests/adminPermissions.test.js) walks every route in the server and fails if an admin route has no permission, if a
// permission name is not in this table, or if a public route appears that is not on the reviewed list.
//
// Roles
//   owner    everything, including (from Step 2) the admin team.
//   manager  runs the business: money, setup, content. Cannot manage admin accounts (Step 2).
//   staff    front-desk work: bookings, payments received, scoring, moderation. No refunds, no deleting, no setup.
//
// An admin account saved before roles existed has no role and counts as OWNER (so nobody is locked out when this is
// released). A role value that is not one of the three counts as STAFF (fail closed).

const ROLES = Object.freeze(["owner", "manager", "staff"]);
const OWNER = "owner";
const MANAGER = "manager";
const STAFF = "staff";

const ALL = [OWNER, MANAGER, STAFF];
const OWNER_MANAGER = [OWNER, MANAGER];

// permission -> roles that have it
const PERMISSIONS = Object.freeze({
    // --- the admin team (owner only)
    "team.view": [OWNER],                // list admin accounts
    "team.manage": [OWNER],              // add, change role, switch off / on, reset password, unlock

    // --- own account, dashboard
    "account.self": ALL,                 // see my details, change my own password
    "dashboard.view": ALL,               // overview numbers (the page the admin opens first)
    "activity.view": [OWNER],            // read the admin activity log (it names admins and their refused attempts)
    "notifications.view": ALL,           // my in-app alerts (each role sees the alerts meant for it); marking read changes only my own read state
    "reports.view": OWNER_MANAGER,       // admin reports (bookings, revenue, payments, refunds, registrations, add-ons); staff see no financial summaries
    "exports.run": OWNER_MANAGER,        // download CSV exports (contact details masked unless players.contact allows full)
    "system.view": OWNER_MANAGER,        // server safety status
    "finance.view": OWNER_MANAGER,       // revenue totals and money summaries (staff see the dashboard without them)

    // --- bookings and money
    "bookings.view": ALL,
    "bookings.confirm": ALL,
    "bookings.cancel": ALL,              // staff are limited to bookings for TODAY (see bookings.cancelAny)
    "bookings.cancelAny": OWNER_MANAGER, // cancel a booking for any date
    "payments.view": ALL,
    "payments.record": ALL,              // money received (cash, UPI, a teammate's share)
    "payments.refund": OWNER_MANAGER,    // money given back (never more than was received: enforced by the ledger)
    "payments.acceptLegacy": OWNER_MANAGER, // accept the amount an older booking showed as paid

    // --- set-up of the business
    "turfs.manage": OWNER_MANAGER,
    "turfs.delete": OWNER_MANAGER,
    "owners.manage": OWNER_MANAGER,      // venue-owner portal links are credentials
    "ownerAlerts.manage": ALL,           // copy / mark sent the alerts meant for venue owners
    "addons.view": ALL,
    "addons.fulfil": ALL,                // mark an add-on order delivered (Completed); never changes money
    "addons.manage": OWNER_MANAGER,
    "coupons.view": ALL,
    "coupons.manage": OWNER_MANAGER,
    "coupons.delete": OWNER_MANAGER,

    // --- events, tournaments, registrations
    "events.manage": OWNER_MANAGER,
    "events.delete": OWNER_MANAGER,
    "tournaments.view": ALL,             // read a bracket, including that of an archived event (the public read hides it)
    "tournaments.score": ALL,            // enter a tournament match score / winner
    "tournaments.manage": OWNER_MANAGER, // teams, fixtures
    "registrations.view": ALL,
    "registrations.confirm": ALL,        // staff may only set a registration to Confirmed (see registrations.edit)
    "registrations.edit": OWNER_MANAGER, // change details, cancel, any other status
    "registrations.delete": OWNER_MANAGER,
    "registrations.fee": ALL,            // record an entry fee that was handed over (record-keeping only, no online payment)
    "registrations.feeAdjust": OWNER_MANAGER, // give an entry fee back, waive or un-waive it
    "registrations.repair": OWNER_MANAGER,    // recount the seats taken in an event

    // --- Live Matches
    "liveMatches.run": ALL,              // create, edit, score, finish
    "liveMatches.delete": OWNER_MANAGER,

    // --- people
    "community.moderate": ALL,           // announcements, player requests, chat messages
    "players.view": ALL,                 // search players, open a profile (staff see phone numbers and e-mails hidden)
    "players.contact": OWNER_MANAGER,    // see a player's full phone number and e-mail address, and search by part of them
    "players.notes": OWNER_MANAGER,      // read and add private admin notes, see why a player is blocked
    "players.block": OWNER_MANAGER,      // block / unblock a player (no new bookings or posts; existing bookings stay)
    "players.manage": OWNER_MANAGER,
    "enquiries.view": ALL,
    "enquiries.manage": ALL,
    "enquiries.idProof": ALL,            // staff check the ID document before approving
    "enquiries.delete": OWNER_MANAGER
});

const PERMISSION_NAMES = Object.freeze(Object.keys(PERMISSIONS));

// The role to use for an admin record. Missing = owner (older accounts); anything unrecognised = staff.
function roleOf(admin) {
    const value = admin && admin.role;
    if (value === undefined || value === null || value === "") return OWNER;
    return ROLES.includes(value) ? value : STAFF;
}

// Does this role have this permission? An unknown permission name is always refused.
function can(role, permission) {
    const allowed = Object.prototype.hasOwnProperty.call(PERMISSIONS, permission) ? PERMISSIONS[permission] : null;
    return !!allowed && allowed.includes(role);
}

module.exports = { ROLES, PERMISSIONS, PERMISSION_NAMES, roleOf, can };
