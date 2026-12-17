"use strict";

// What an admin may see of a player's personal details, by role.
//
//   players.contact (owner, manager)  full phone number and e-mail address
//   everyone else (staff)             phone shown as ******3210, e-mail as a***@gmail.com
//
// Staff can still FIND a player by typing the full 10-digit number (a front-desk need) but cannot search by part of a number
// or an e-mail, which would let them read numbers out one digit at a time.

const { can } = require("./adminPermissions");

function maskPhone(phone) {
    const digits = String(phone || "").replace(/\D/g, "");
    if (!digits) return "";
    if (digits.length <= 4) return "*".repeat(digits.length);
    return "*".repeat(digits.length - 4) + digits.slice(-4);
}

function maskEmail(email) {
    const value = String(email || "").trim();
    const at = value.lastIndexOf("@");
    if (at < 1) return value ? "***" : "";
    return `${value[0]}***${value.slice(at)}`;
}

const canSeeContact = (role) => can(role, "players.contact");

// A phone or e-mail as the given role may see it.
const phoneFor = (role, phone) => (canSeeContact(role) ? phone || "" : maskPhone(phone));
const emailFor = (role, email) => (canSeeContact(role) ? email || "" : maskEmail(email));

module.exports = { maskPhone, maskEmail, canSeeContact, phoneFor, emailFor };
