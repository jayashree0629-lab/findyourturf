"use strict";

// One-time temporary passwords for new admins and for password resets.
//
// * Generated with the operating system's secure random generator (crypto.randomInt), never Math.random.
// * 16 characters from a 55-character alphabet without look-alikes (no 0 O 1 l I), written in groups of four:
//   XXXX-XXXX-XXXX-XXXX. About 92 bits of randomness; always passes the admin password rules (length, not a common password).
// * The caller shows it ONCE in the reply and stores only its bcrypt hash. It is never logged and cannot be read again.
// * It works only until the account's first password change (the stored hash is replaced) or until it expires.

const crypto = require("crypto");

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"; // 55 characters, no 0 O 1 l I
const GROUPS = 4;
const GROUP_LENGTH = 4;
const TEMP_PASSWORD_DAYS = 7; // how long a temporary password may be used to sign in for the first time

function generateTempPassword(randomInt = crypto.randomInt) {
    const groups = [];
    for (let g = 0; g < GROUPS; g += 1) {
        let part = "";
        for (let i = 0; i < GROUP_LENGTH; i += 1) part += ALPHABET[randomInt(0, ALPHABET.length)];
        groups.push(part);
    }
    return groups.join("-");
}

function tempPasswordExpiry(now = Date.now()) {
    return new Date(now + TEMP_PASSWORD_DAYS * 24 * 60 * 60 * 1000);
}

module.exports = { generateTempPassword, tempPasswordExpiry, ALPHABET, TEMP_PASSWORD_DAYS };
