"use strict";

// What a role that may not see the business's money figures gets instead of them.
//
// Owners and managers ("finance.view") see revenue totals as before. Staff (front desk) still see everything they need to
// serve a customer (each booking, what is paid / pending on that booking, counts), but NOT revenue totals, the value of
// bookings, discounts given, the sales chart's money, per-turf revenue, or the total still to collect. Hidden numbers are
// replaced by null and the reply says `financialsHidden: true`, so a screen can show "–" instead of 0.

const { can } = require("./adminPermissions");

function hideInsights(body) {
    if (!body || typeof body !== "object") return body;
    return {
        ...body,
        revenue: { total: null, booked: null, discountsGiven: null },
        week: Array.isArray(body.week) ? body.week.map((day) => ({ ...day, revenue: null })) : body.week,
        topTurfs: Array.isArray(body.topTurfs) ? body.topTurfs.map((t) => ({ ...t, revenue: null })) : body.topTurfs,
        pending: body.pending ? { amount: null, count: body.pending.count } : body.pending,
        financialsHidden: true
    };
}

function hideStats(body) {
    if (!body || typeof body !== "object" || !body.stats) return body;
    return { ...body, stats: { ...body.stats, totalRevenue: null }, financialsHidden: true };
}

// Middleware for a route: put it right after requirePermission. For roles without "finance.view" the successful reply
// is passed through `hide` before it is sent. Errors are never changed.
function financialFilter(hide) {
    return function filterFinancials(req, res, next) {
        if (req.admin && !can(req.admin.role, "finance.view")) {
            const send = res.json.bind(res);
            res.json = (body) => send(res.statusCode >= 200 && res.statusCode < 300 ? hide(body) : body);
        }
        return next();
    };
}

module.exports = { hideInsights, hideStats, financialFilter };
