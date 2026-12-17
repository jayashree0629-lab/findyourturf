const dns = require("dns");

dns.setServers(["8.8.8.8", "8.8.4.4"]);

const express = require("express");
const cors = require("cors");
const { loadEnvFiles } = require("./utils/loadEnv");
const http = require("http");
const { Server } = require("socket.io");

// backend/.env.local (your machine, git-ignored) first, then the committed backend/.env; real environment variables always win.
loadEnvFiles(__dirname);

const { securityHeaders } = require("./utils/securityHeaders");
const { redactPath } = require("./utils/logRedact");
const { createOriginPolicy } = require("./utils/originPolicy");
const { isProduction, trustProxyHops, corsRelaxed, settingWarnings } = require("./utils/runtimeSettings");

const connectDB = require("./config/db");
const seedAdmin = require("./config/seedAdmin");
const seedTurfs = require("./config/seedTurfs");
const seedAddons = require("./config/seedAddons");
const mongoose = require("mongoose");
const Booking = require("./models/Booking");
const { createBookingIndexGuard } = require("./utils/bookingIndexGuard");
const { startupSeedsEnabled } = require("./utils/startupSeeds");
const { publicWriteLimit } = require("./utils/publicWriteLimit");

const app = express();
const server = http.createServer(app);

// Render puts one proxy in front of this server. Telling Express so makes req.ip the real visitor address, which the
// admin sign-in lock and the rate limiter depend on. TRUST_PROXY_HOPS can change the number without a code change.
app.set("trust proxy", trustProxyHops(process.env));
app.disable("x-powered-by");
app.use(securityHeaders({ production: isProduction(process.env) }));

for (const warning of settingWarnings(process.env)) console.warn("⚠️  " + warning);

// Which websites may call the API from a browser (see utils/originPolicy.js and utils/runtimeSettings.js).
// In production only the addresses in CLIENT_ORIGINS are allowed. Developers' own computers (localhost, 192.168.x.x)
// are allowed outside production, or when CORS_ALLOW_LOCALHOST=true is set on purpose.
const isAllowedOrigin = createOriginPolicy({
  relaxed: corsRelaxed(process.env),
  configured: process.env.CLIENT_ORIGINS,
});

// Marker so the error handler below can tell a CORS rejection apart from any
// other error, without inspecting the (browser-supplied, spoofable) message.
class CorsOriginError extends Error {
  constructor(origin) {
    super(`CORS blocked origin: ${origin}`);
    this.name = "CorsOriginError";
    this.origin = origin;
  }
}

const corsOptions = {
  origin(origin, callback) {
    if (isAllowedOrigin(origin)) {
      callback(null, true);
      return;
    }

    callback(new CorsOriginError(origin));
  },
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Booking-Key"],
  // lets the admin site read the file name and paging of a CSV export from the answer
  exposedHeaders: ["Content-Disposition", "X-Total-Count", "X-Page", "X-Has-More"],
  optionsSuccessStatus: 204,
};

// Safe, non-sensitive request log: method + path + origin + whether CORS
// allowed it. No headers, bodies, tokens or credentials are ever logged.
// Cheap enough to leave on permanently — it's the only visibility Render's
// dashboard gives you into "which origin got rejected and when".
app.use((req, res, next) => {
  const origin = req.headers.origin || "(no origin)";
  const allowed = isAllowedOrigin(req.headers.origin);
  console.log(`[req] ${req.method} ${redactPath(req.path)} | origin=${origin} | corsAllowed=${allowed}`);
  next();
});

const io = new Server(server, {
  cors: {
    origin(origin, callback) {
      if (isAllowedOrigin(origin)) {
        callback(null, true);
        return;
      }
      callback(new Error(`CORS blocked socket origin: ${origin}`));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "X-Booking-Key"],
    credentials: true,
  },
});

app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));

// Student ID-card photos are sent as compressed data URLs, so this one router
// accepts a larger body. Must come before the global (small) JSON parser.
// Razorpay webhook: its signature is over the EXACT bytes, so it gets the raw body (before the JSON parser below).
const razorpayRoutes = require("./routes/razorpayRoutes");
app.post("/api/payments/razorpay/webhook", express.raw({ type: "*/*", limit: "256kb" }), razorpayRoutes.webhookHandler);

app.use("/api/zones", express.json({ limit: "1mb" }));
app.use(express.json());

app.set("io", io);

app.get("/", (req, res) => {
  res.json({
    success: true,
    message: "Turf Hub Backend Running",
  });
});

const authRoutes = require("./routes/authRoutes");
const adminRoutes = require("./routes/adminRoutes");
const adminPlayerRoutes = require("./routes/adminPlayerRoutes");
const adminRegistrationRoutes = require("./routes/adminRegistrationRoutes");
const adminPaymentRoutes = require("./routes/adminPaymentRoutes");
const adminAddonOrderRoutes = require("./routes/adminAddonOrderRoutes");
const adminReportRoutes = require("./routes/adminReportRoutes");
const adminExportRoutes = require("./routes/adminExportRoutes");
const adminActivityRoutes = require("./routes/adminActivityRoutes");
const adminNotificationRoutes = require("./routes/adminNotificationRoutes");
// Generous per-address limit on the public routes that write data (see utils/publicWriteLimit.js).
app.use(publicWriteLimit);
app.use("/api/auth", authRoutes);

// Admin account and admin team (P4)
app.use("/api/admin/players", adminPlayerRoutes);
app.use("/api/admin/registrations", adminRegistrationRoutes);
app.use("/api/admin/payments", adminPaymentRoutes);
app.use("/api/admin/online-payments", require("./routes/adminOnlinePaymentRoutes"));
app.use("/api/payments/razorpay", razorpayRoutes);
app.use("/api/admin/addon-orders", adminAddonOrderRoutes);
app.use("/api/admin/reports", adminReportRoutes);
app.use("/api/admin/exports", adminExportRoutes);
app.use("/api/admin/activity", adminActivityRoutes);
app.use("/api/admin/notifications", adminNotificationRoutes);
app.use("/api/admin", adminRoutes);

const eventRoutes = require("./routes/eventRoutes");
app.use("/api/events", eventRoutes);

const dashboardRoutes = require("./routes/dashboardRoutes");
app.use("/api/dashboard", dashboardRoutes);

const registrationRoutes = require("./routes/registrationRoutes");
app.use("/api/registrations", registrationRoutes);

const turfRoutes = require("./routes/turfRoutes");
app.use("/api/turfs", turfRoutes);

const bookingRoutes = require("./routes/bookingRoutes");
app.use("/api/bookings", bookingRoutes);

const addonRoutes = require("./routes/addonRoutes");
app.use("/api/addons", addonRoutes);

const visitorRoutes = require("./routes/visitorRoutes");
app.use("/api/visitors", visitorRoutes);

const playerRoutes = require("./routes/playerRoutes");
app.use("/api/players", playerRoutes);

const chatRoutes = require("./routes/chatRoutes");
app.use("/api/chat", chatRoutes);

const communityRoutes = require("./routes/communityRoutes");
app.use("/api/community", communityRoutes);

const zoneRoutes = require("./routes/zoneRoutes");
app.use("/api/zones", zoneRoutes);

const { couponRouter, rewardsRouter } = require("./routes/couponRoutes");
app.use("/api/coupons", couponRouter);
app.use("/api/rewards", rewardsRouter);

const insightsRoutes = require("./routes/insightsRoutes");
app.use("/api/insights", insightsRoutes);

const { adminRouter: ownerAdminRoutes, portalRouter: ownerPortalRoutes } = require("./routes/ownerRoutes");
app.use("/api/owners", ownerAdminRoutes);
app.use("/api/owner-portal", ownerPortalRoutes);

const tournamentRoutes = require("./routes/tournamentRoutes");
app.use("/api/tournaments", tournamentRoutes);

const userRoutes = require("./routes/userRoutes");
app.use("/api/users", userRoutes);

const liveMatchRoutes = require("./routes/liveMatchRoutes");
app.use("/api/live-matches", liveMatchRoutes);

// 404 for unknown API paths — keeps the response JSON instead of Express's
// default HTML page, matching every other route in this app.
app.use("/api", (req, res) => {
  res.status(404).json({ success: false, message: "Not found" });
});

// Central error handler (must be defined last, with all 4 params, for
// Express to treat it as one). A rejected CORS origin — the `cors` package
// calls next(err) internally when its origin callback receives an Error —
// previously fell through to Express's default HTML 500 page with no CORS
// headers, which is indistinguishable from a real server crash both to
// curl/log output and, from the browser, to any other "Failed to fetch".
// This turns that into a clean, correctly-coded JSON response instead.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof CorsOriginError) {
    console.log(`[cors] rejected origin=${err.origin} on ${req.method} ${redactPath(req.path)}`);
    return res.status(403).json({
      success: false,
      message: "This origin is not allowed to access the API. Add it to CLIENT_ORIGINS."
    });
  }

  if (err.type === "entity.too.large") {
    return res.status(413).json({ success: false, message: "That upload is too large. Please use a smaller photo." });
  }

  console.error("Unhandled error:", err && err.name, String((err && err.message) || "").slice(0, 300));
  res.status(500).json({ success: false, message: "Something went wrong." });
});

io.on("connection", (socket) => {
  console.log("✅ Client connected:", socket.id);

  // Chat rooms: a client subscribes to a room to receive its live messages.
  // Room names are validated; access to a game's private room is enforced when
  // messages are read or posted over HTTP (see routes/chatRoutes.js).
  socket.on("chat:join", (room) => {
    if (typeof room === "string" && /^[a-z0-9-]{1,40}$/.test(room)) {
      socket.join(`chat:${room}`);
    }
  });
  socket.on("chat:leave", (room) => {
    if (typeof room === "string") socket.leave(`chat:${room}`);
  });

  socket.on("disconnect", () => {
    console.log("❌ Client disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 5000;

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${PORT} is already in use by another process.`);
    console.error(`👉 To terminate the process on Windows: netstat -ano | findstr :${PORT} and taskkill /PID <PID> /F`);
    process.exit(1);
  } else {
    console.error("❌ Server error:", err.message);
    process.exit(1);
  }
});

async function startServer() {
  try {
    await connectDB();
    // Admin sign-in locks saved before a restart are loaded back, so a restart does not clear them.
    const restoredLocks = await require("./routes/authRoutes").loginStore.hydrate();
    if (restoredLocks) console.log(`Restored ${restoredLocks} saved sign-in counter(s).`);
    await seedAdmin();
    if (startupSeedsEnabled()) {
      await seedTurfs();
      await seedAddons();
    } else {
      console.log("Turf and add-on start-up seeds are off (set STARTUP_SEEDS=on to run them on a new empty database).");
    }

    // Booking is switched on only after the unique slot index is verified (see utils/bookingIndexGuard.js). If that
    // fails the site still starts; creating a booking answers 503 "paused" and the reason is logged.
    const bookingGuard = createBookingIndexGuard({
      getCollection: () => mongoose.connection.db.collection(Booking.collection.name),
    });
    app.set("bookingGuard", bookingGuard);
    await bookingGuard.start();

    // Online bookings that are still unpaid when their 10-minute window ends are released (see utils/onlinePayments.js).
    const sweepEvery = Number(process.env.BOOKING_SWEEPER_SECONDS === undefined ? 60 : process.env.BOOKING_SWEEPER_SECONDS);
    if (sweepEvery > 0 && process.env.NODE_ENV !== "test") {
      const { expireHolds } = require("./utils/onlinePayments");
      const timer = setInterval(() => {
        expireHolds({ ctx: { emit: (e, p) => io.emit(e, p) } }).catch((e) => console.error("Hold sweep failed:", e && e.name));
      }, sweepEvery * 1000);
      timer.unref();
    }

    // E-mails that failed for a temporary reason are tried again (see utils/playerEmails.js). Does nothing when no e-mail provider is set up.
    if (process.env.NODE_ENV !== "test") require("./utils/playerEmails").startRetryTimer();

    server.listen(PORT, "0.0.0.0", () => {
      console.log("----------------------------------");
      console.log("🚀 TURF HUB BACKEND");
      console.log("----------------------------------");
      console.log(`✅ Server: http://localhost:${PORT}`);
      console.log(`✅ Socket.IO: http://localhost:${PORT}`);
      console.log("✅ MongoDB connected");
      console.log("----------------------------------");
    });
  } catch (error) {
    console.error("❌ Failed to start server:");
    console.error(error.message);

    process.exit(1);
  }
}

startServer();
