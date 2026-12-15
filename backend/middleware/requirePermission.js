"use strict";

// Put right after `protect` on every admin route:
//
//   router.post("/:id/refunds", protect, requirePermission("payments.refund", { amount: true }), handler)
//
// protect proves WHO the admin is (and puts their role on req.admin). This proves the admin's ROLE may do THIS. A refusal is
// a 403 and is written to the activity log. The role is read from the account on every request (see authMiddleware), so
// changing someone's role takes effect at once.
//
// Options
//   audit   true | false | "auto"   write a log line after the request finishes. "auto" (default) = every request that
//                                   changes something (not GET). Use true for reads of sensitive data, false for very
//                                   frequent actions (every ball of a live match).
//   amount  true                    also log the amount in the request (money actions).
//   scope   { unless, check }       a limit for roles that do NOT have the permission named in `unless`.
//                                   check(req) returns null (allowed) or a sentence explaining the refusal.

const { can, PERMISSIONS } = require("../utils/adminPermissions");
const audit = require("../utils/audit");

const FORBIDDEN = "You do not have permission to do this.";
const PASSWORD_CHANGE_MESSAGE = "You must choose a new password before you can continue.";

function requirePermission(permission, options = {}) {
    if (!Object.prototype.hasOwnProperty.call(PERMISSIONS, permission)) {
        throw new Error(`requirePermission: unknown permission "${permission}"`);
    }
    if (options.scope && !Object.prototype.hasOwnProperty.call(PERMISSIONS, options.scope.unless)) {
        throw new Error(`requirePermission: unknown scope permission "${options.scope.unless}"`);
    }
    const mode = options.audit === undefined ? "auto" : options.audit;

    async function permissionGuard(req, res, next) {
        const admin = req.admin;
        if (!admin || !admin.role) {
            return res.status(401).json({ success: false, message: "Authentication required" });
        }

        const refuse = (message, code, reason) => {
            audit.record(audit.buildEntry(req, { statusCode: 403 }, { action: permission, outcome: "denied", reason }));
            return res.status(403).json({ success: false, message, code });
        };

        // A temporary password may only be used to choose a new one. Every other admin route is closed until then.
        if (admin.mustChangePassword && permission !== "account.self") {
            return res.status(403).json({ success: false, message: PASSWORD_CHANGE_MESSAGE, code: "PASSWORD_CHANGE_REQUIRED" });
        }

        if (!can(admin.role, permission)) return refuse(FORBIDDEN, "FORBIDDEN", "role has no permission");

        if (options.scope && !can(admin.role, options.scope.unless)) {
            let limit;
            try {
                limit = await options.scope.check(req);
            } catch (error) {
                console.error("Permission scope check failed:", error && error.name);
                return res.status(503).json({ success: false, message: "The service is busy. Please try again in a moment." });
            }
            if (limit) return refuse(limit, "OUT_OF_SCOPE", "outside what this role may do");
        }

        const wanted = mode === true || (mode === "auto" && req.method !== "GET" && req.method !== "HEAD");
        if (wanted) {
            res.once("finish", () => {
                const outcome = res.statusCode < 400 ? "success" : "failed";
                audit.record(audit.buildEntry(req, res, { action: permission, outcome, withAmount: !!options.amount }));
            });
        }
        return next();
    }

    permissionGuard.permission = permission;
    permissionGuard.isPermissionGuard = true;
    return permissionGuard;
}

module.exports = requirePermission;
module.exports.FORBIDDEN = FORBIDDEN;
module.exports.PASSWORD_CHANGE_MESSAGE = PASSWORD_CHANGE_MESSAGE;
