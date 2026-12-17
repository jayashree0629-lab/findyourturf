"use strict";

// Read-only smoke test for a running backend (local, preview or live). It sends only GET and OPTIONS requests, never
// signs in, and writes nothing: no booking, no account, no database record.
//
//   node scripts/smokeReadOnly.js --base=https://your-backend.example --origin=https://your-player-site.example
//   node scripts/smokeReadOnly.js --base=http://127.0.0.1:5015
//   add --production to also require the production-only protections (HTTPS and the HSTS header)
//
// --origin is a website address that SHOULD be allowed to call the API (CLIENT_ORIGINS). Without it the
// "allowed website" check is skipped. Exit code 0 = every check passed, 1 = something failed, 2 = bad usage.
// Nothing secret is read or printed.

function parseArgs(argv) {
    const out = { production: false };
    for (const arg of argv) {
        if (arg === "--production") out.production = true;
        else if (arg.startsWith("--base=")) out.base = arg.slice(7).replace(/\/+$/, "");
        else if (arg.startsWith("--origin=")) out.origin = arg.slice(9).replace(/\/+$/, "");
        else return { error: `Unknown option: ${arg}` };
    }
    if (!out.base || !/^https?:\/\//i.test(out.base)) return { error: "Give --base=<backend address> (http:// or https://)." };
    return out;
}

async function run(options, { fetchImpl = fetch, log = console } = {}) {
    const { base, origin, production } = options;
    const results = [];
    const check = (name, ok, detail = "") => {
        results.push({ name, ok: Boolean(ok), detail });
        log.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` (${detail})` : ""}`);
    };
    const get = async (path, init = {}) => {
        try {
            const response = await fetchImpl(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(60000), ...init });
            let body = null;
            try { body = await response.clone().json(); } catch { /* not JSON */ }
            return { status: response.status, headers: response.headers, body };
        } catch (error) {
            return { status: 0, headers: new Headers(), body: null, error: error && error.name };
        }
    };

    const health = await get("/");
    check("backend answers and says it is running", health.status === 200 && health.body && health.body.success === true, `HTTP ${health.status}`);

    const turfs = await get("/api/turfs");
    check("public turf list works", turfs.status === 200 && Array.isArray(turfs.body), `HTTP ${turfs.status}${Array.isArray(turfs.body) ? `, ${turfs.body.length} turfs` : ""}`);

    for (const path of ["/api/admin/team", "/api/users", "/api/registrations", "/api/bookings/safety-status", "/api/admin/payments", "/api/admin/exports/payments.csv"]) {
        const r = await get(path);
        check(`${path} refuses a visitor without a login`, r.status === 401 || r.status === 403, `HTTP ${r.status}`);
    }

    const missing = await get("/api/this-route-does-not-exist");
    const text = JSON.stringify(missing.body || {});
    check("unknown address gives a clean 404 with no internal details", missing.status === 404 && !/node_modules|at \w+ \(|stack/i.test(text), `HTTP ${missing.status}`);

    const h = health.headers;
    check("security header: X-Content-Type-Options", String(h.get("x-content-type-options") || "").toLowerCase() === "nosniff");
    check("security header: X-Frame-Options or frame-ancestors", Boolean(h.get("x-frame-options")) || /frame-ancestors/i.test(h.get("content-security-policy") || ""));
    check("server does not advertise Express (X-Powered-By absent)", !h.get("x-powered-by"));
    if (production) {
        check("address uses HTTPS", base.startsWith("https://"));
        check("HSTS header present", /max-age=\d+/i.test(h.get("strict-transport-security") || ""));
    }

    const evil = await get("/api/turfs", { method: "OPTIONS", headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "GET" } });
    check("a stranger's website is not allowed by CORS", !evil.headers.get("access-control-allow-origin") || evil.status >= 400, `HTTP ${evil.status}`);

    if (origin) {
        const ok = await get("/api/turfs", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "GET" } });
        check("your website address is allowed by CORS", ok.headers.get("access-control-allow-origin") === origin, `HTTP ${ok.status}`);
    } else {
        log.log("SKIP  your website address CORS check (give --origin=<site address> to run it)");
    }

    const failed = results.filter((r) => !r.ok).length;
    log.log(failed === 0 ? `\nALL ${results.length} CHECKS PASSED` : `\n${failed} OF ${results.length} CHECKS FAILED`);
    return failed === 0 ? 0 : 1;
}

if (require.main === module) {
    const options = parseArgs(process.argv.slice(2));
    if (options.error) {
        console.error(options.error);
        process.exit(2);
    }
    run(options).then((code) => process.exit(code));
}

module.exports = { parseArgs, run };
