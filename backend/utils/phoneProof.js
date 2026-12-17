"use strict";

// "This phone number was proven with a one-time code": a short-lived signed token the player's app sends back with
// register / sign-in / Google-link requests. It carries ONLY the phone number. It can never be used as an admin token
// (different audience, no admin id; admin routes also require the admin to exist), and it cannot be forged without JWT_SECRET.

const jwt = require("jsonwebtoken");

const AUDIENCE = "fyt-phone-proof";
const TTL_SECONDS = 15 * 60;

const otpRequired = (env = process.env) => String(env.PLAYER_OTP_REQUIRED || "").toLowerCase() === "true";

function signPhoneProof(phone, { env = process.env, purpose = "phone" } = {}) {
    return jwt.sign({ typ: "phone-proof", sub: String(phone), purpose }, env.JWT_SECRET, { algorithm: "HS256", expiresIn: TTL_SECONDS, audience: AUDIENCE });
}

// true only for a valid, unexpired token issued for exactly this phone number
function hasPhoneProof(token, phone, { env = process.env } = {}) {
    if (typeof token !== "string" || token.length > 2000 || !phone) return false;
    try {
        const c = jwt.verify(token, env.JWT_SECRET, { algorithms: ["HS256"], audience: AUDIENCE });
        return c.typ === "phone-proof" && c.sub === String(phone);
    } catch {
        return false;
    }
}

module.exports = { signPhoneProof, hasPhoneProof, otpRequired, TTL_SECONDS };
