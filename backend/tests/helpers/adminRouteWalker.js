"use strict";

// Lists every route of the server (without starting it) and says whether it is an admin route and which permission it asks for.
// Used by tests/adminPermissions.test.js. The mount table must name every file in routes/: adding a routes file without
// listing it here fails the test, so a new route can never slip in unchecked.

const fs = require("fs");
const path = require("path");

const ROUTES_DIR = path.join(__dirname, "..", "..", "routes");

// file -> [ [export name or null, mount path] ]  (mounted in server.js)
const MOUNTS = {
    "addonRoutes.js": [[null, "/api/addons"]],
    "adminPlayerRoutes.js": [[null, "/api/admin/players"]],
    "adminRegistrationRoutes.js": [[null, "/api/admin/registrations"]],
    "adminPaymentRoutes.js": [[null, "/api/admin/payments"]],
    "adminOnlinePaymentRoutes.js": [[null, "/api/admin/online-payments"]],
    "adminAddonOrderRoutes.js": [[null, "/api/admin/addon-orders"]],
    "adminReportRoutes.js": [[null, "/api/admin/reports"]],
    "adminExportRoutes.js": [[null, "/api/admin/exports"]],
    "adminActivityRoutes.js": [[null, "/api/admin/activity"]],
    "adminNotificationRoutes.js": [[null, "/api/admin/notifications"]],
    "adminRoutes.js": [[null, "/api/admin"]],
    "authRoutes.js": [[null, "/api/auth"]],
    "bookingRoutes.js": [[null, "/api/bookings"]],
    "chatRoutes.js": [[null, "/api/chat"]],
    "communityRoutes.js": [[null, "/api/community"]],
    "couponRoutes.js": [["couponRouter", "/api/coupons"], ["rewardsRouter", "/api/rewards"]],
    "dashboardRoutes.js": [[null, "/api/dashboard"]],
    "eventRoutes.js": [[null, "/api/events"]],
    "insightsRoutes.js": [[null, "/api/insights"]],
    "liveMatchRoutes.js": [[null, "/api/live-matches"]],
    "ownerRoutes.js": [["adminRouter", "/api/owners"], ["portalRouter", "/api/owner-portal"]],
    "playerRoutes.js": [[null, "/api/players"]],
    "razorpayRoutes.js": [[null, "/api/payments/razorpay"]],
    "registrationRoutes.js": [[null, "/api/registrations"]],
    "tournamentRoutes.js": [[null, "/api/tournaments"]],
    "turfRoutes.js": [[null, "/api/turfs"]],
    "userRoutes.js": [[null, "/api/users"]],
    "visitorRoutes.js": [[null, "/api/visitors"]],
    "zoneRoutes.js": [[null, "/api/zones"]]
};

function routeFilesNotInMountTable() {
    return fs.readdirSync(ROUTES_DIR).filter((f) => f.endsWith(".js") && !MOUNTS[f]);
}

function loadRouters() {
    const out = [];
    for (const [file, mounts] of Object.entries(MOUNTS)) {
        const mod = require(path.join(ROUTES_DIR, file));
        for (const [exportName, mount] of mounts) out.push({ file, mount, router: exportName ? mod[exportName] : mod });
    }
    return out;
}

// One entry per (method, path): { key: "GET /api/x/:id", handlers, guarded, permissionGuard, protectIndex, permIndex, route }
function walk() {
    const result = [];
    for (const { file, mount, router } of loadRouters()) {
        let routerGuarded = false;
        for (const layer of router.stack) {
            if (!layer.route) {
                if (layer.handle && layer.handle.isAdminGuard) routerGuarded = true;
                continue;
            }
            const handlers = layer.route.stack.map((l) => l.handle);
            for (const method of Object.keys(layer.route.methods).filter((m) => layer.route.methods[m])) {
                const protectIndex = handlers.findIndex((h) => h && h.isAdminGuard);
                const permIndex = handlers.findIndex((h) => h && h.isPermissionGuard);
                result.push({
                    file,
                    key: `${method.toUpperCase()} ${mount}${layer.route.path === "/" ? "" : layer.route.path}`,
                    method: method.toUpperCase(),
                    handlers,
                    routerGuarded,
                    guarded: routerGuarded || protectIndex >= 0,
                    protectIndex,
                    permIndex,
                    permission: permIndex >= 0 ? handlers[permIndex].permission : null,
                    path: layer.route.path,
                    mount
                });
            }
        }
    }
    return result;
}

module.exports = { MOUNTS, ROUTES_DIR, routeFilesNotInMountTable, walk };
