const jwt = require("jsonwebtoken");
const { roleOf } = require("../utils/adminPermissions");

// Admin sign-in check used by every admin-only route.
//
// A request passes only if ALL of these are true:
//   1. it carries "Authorization: Bearer <token>";
//   2. the token is signed with our secret (HS256 only) and has not expired;
//   3. the admin account named in the token still exists and is not switched off (looked up on every request, so
//      deleting or deactivating an admin cuts off their access immediately);
//   4. the token's version matches the account's current version (raised when the password is changed).
// Every failure gives the same 401 text, so callers learn nothing about why. A database error is a 503, not a 401.
// Tokens issued before this check existed have the same shape (adminId, email) and keep working until they expire.

const OBJECT_ID = /^[a-f0-9]{24}$/i;

const unauthorised = (res, message) => res.status(401).json({ success: false, message });

function createProtect({ findAdmin, getSecret = () => process.env.JWT_SECRET } = {}) {
    return async function protect(req, res, next) {
        const header = req.headers.authorization;
        const match = typeof header === "string" ? /^Bearer\s+(\S+)$/i.exec(header) : null;
        if (!match) return unauthorised(res, "Authentication required");

        let payload;
        try {
            payload = jwt.verify(match[1], getSecret(), { algorithms: ["HS256"] });
        } catch {
            return unauthorised(res, "Invalid or expired token");
        }
        if (!payload || typeof payload.adminId !== "string" || !OBJECT_ID.test(payload.adminId)) {
            return unauthorised(res, "Invalid or expired token");
        }

        let admin;
        try {
            admin = await findAdmin(payload.adminId);
        } catch (error) {
            console.error("Admin lookup failed:", error && error.name);
            return res.status(503).json({ success: false, message: "The service is busy. Please try again in a moment." });
        }
        if (!admin || admin.active === false || (admin.tokenVersion || 0) !== (payload.tv || 0)) {
            return unauthorised(res, "Invalid or expired token");
        }

        // Same fields as before (adminId, email, name) plus the ROLE, read from the account on every request so that a
        // demotion works at once. Accounts saved before roles existed have none and count as owner (utils/adminPermissions.js).
        req.admin = { adminId: String(admin._id), email: admin.email, name: admin.name, role: roleOf(admin), mustChangePassword: admin.mustChangePassword === true };
        return next();
    };
}

// The real one: reads the admin from the database. (The model is loaded lazily so unit tests can use createProtect.)
const protect = createProtect({
    findAdmin: (id) => require("../models/Admin").findById(id).select("name email active tokenVersion role mustChangePassword").lean()
});
protect.isAdminGuard = true;

module.exports = protect;
module.exports.createProtect = createProtect;
