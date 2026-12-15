const express = require("express");
const mongoose = require("mongoose");
const Booking = require("../models/Booking");
const Turf = require("../models/Turf");
const User = require("../models/User");
const AddonBooking = require("../models/AddonBooking");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { computeBookingPrice, slotStartMs } = require("../utils/turfPricing");
const { resolveAddons } = require("../utils/addonPricing");
const { normalisePhone } = require("../utils/phone");
const { paymentSummary, inferredSummary } = require("../utils/payments");
const playerBlock = require("../utils/playerBlock");
const L = require("../utils/paymentLedger");
const { requireBookingReady } = require("../utils/bookingIndexGuard");
const { notifyOwner } = require("../utils/ownerNotify");
const Coupon = require("../models/Coupon");
const { validateCoupon, consumeCoupon, releaseCoupon } = require("../utils/coupons");
const { safeMessage } = require("../utils/httpErrors");
const { createRateLimiter } = require("../utils/rateLimit");
const { readBookingKey, hashBookingKey, visibleTo, mayAct } = require("../utils/bookingKey");
const V = require("../utils/bookingValidation");
const alerts = require("../utils/adminAlerts");

const router = express.Router();

// Staff (the lowest admin role) may cancel only bookings whose playing day is TODAY in Coimbatore. Owners and managers
// can cancel any booking (permission "bookings.cancelAny"). Returns null when allowed, or the sentence to show.
// A booking that does not exist is let through: the cancel route itself answers "not found".
async function staffSameDayOnly(req) {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return null;
    const found = await Booking.findById(req.params.id).select("bookingDate").lean();
    if (!found || !found.bookingDate) return null;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const playDay = new Date(found.bookingDate).toISOString().slice(0, 10); // booking dates are stored as a day at midnight UTC
    return playDay === today ? null : "Staff can only cancel bookings for today. Please ask a manager or an owner to cancel this one.";
}

// Looking up and cancelling bookings by phone number can be tried over and over, so both are limited per address.
// The limits are generous (one network can be a whole campus); they only stop scripts that try numbers in bulk.
const bookingLookupLimiter = createRateLimiter({
    envKey: "RATE_LIMIT_BOOKING_LOOKUP_MAX",
    defaultMax: 90,
    message: "Too many booking look-ups from your network."
});
const bookingCancelLimiter = createRateLimiter({
    envKey: "RATE_LIMIT_BOOKING_CANCEL_MAX",
    defaultMax: 20,
    message: "Too many cancellation attempts from your network."
});

// True when the database refused a booking because another active booking already holds the slot.
function isSlotTaken(err) {
    return !!err && err.code === 11000 && /slotKey|unique_active_slot/.test(
        JSON.stringify(err.keyPattern || {}) + String(err.message || "")
    );
}

// Creates a booking. If the database refuses because the slot key is held by a booking that is already CANCELLED
// (a booking cancelled by something that did not release the key: an older server version, or a manual edit),
// the stale key is cleared and the create is tried once more. A key held by a live booking is never touched.
async function createWithSlot(fields) {
    try {
        return await Booking.create(fields);
    } catch (err) {
        if (!isSlotTaken(err) || !fields.slotKey) throw err;
        const holder = await Booking.findOne({ slotKey: fields.slotKey }).select("status");
        if (!holder || holder.status !== "Cancelled") throw err;
        await Booking.updateOne({ _id: holder._id, status: "Cancelled" }, { $unset: { slotKey: 1 } });
        return await Booking.create(fields);
    }
}

// Players can cancel themselves up to this many hours before the slot starts.
const SELF_CANCEL_WINDOW_HOURS = 2;

// Shared by the player and admin cancel paths: frees add-ons, gives back a
// used coupon, tells connected clients the slot is open again.
async function applyCancellation(req, booking) {
    booking.status = "Cancelled";
    booking.slotKey = undefined; // frees the slot for the unique-slot index, so it can be booked again
    const saved = await booking.save();

    // A cancelled booking that still holds recorded money needs a refund: tell the owners and managers (best effort).
    if (L.isLedger(saved) && L.netHeld(saved) > 0) alerts.raise("refund_due", { targets: { booking: String(saved._id) }, dedupe: String(saved._id) });

    // Add-ons that were already delivered (Completed) stay Completed; only the ones still to come are cancelled.
    await AddonBooking.updateMany(
        { booking: booking._id, status: "Confirmed" },
        {
            $set: { status: "Cancelled" },
            $push: { statusHistory: { from: "Confirmed", to: "Cancelled", at: new Date(), reason: "The booking was cancelled" } }
        }
    );

    if (booking.couponCode) {
        const coupon = await Coupon.findOne({ code: booking.couponCode });
        const phone = normalisePhone(booking.contactPhone) || booking.contactPhone;
        if (coupon) await releaseCoupon(coupon, phone).catch(() => {});
    }

    emit(req, "booking:cancelled", {
        _id: booking._id,
        turf: String(booking.turf),
        bookingDate: booking.bookingDate.toISOString(),
        startTime: booking.startTime
    });

    const turfDoc = await Turf.findById(booking.turf);
    await notifyOwner("BOOKING_CANCELLED", turfDoc, booking);

    return saved;
}

// Link an existing User if one already matches the contact details. The player
// app has no login, so we never create accounts here — the booking's contact
// snapshot (name / phone / email) is the source of truth.
async function linkUser({ user, phone, email }) {
    try {
        if (user && mongoose.Types.ObjectId.isValid(user)) {
            const byId = await User.findById(user);
            if (byId) return byId._id;
        }
        const cleanEmail = (email || "").trim().toLowerCase();
        const cleanPhone = (phone || "").trim();
        const match =
            (cleanEmail && (await User.findOne({ email: cleanEmail }))) ||
            (cleanPhone && (await User.findOne({ phone: cleanPhone })));
        return match ? match._id : null;
    } catch {
        return null;
    }
}

function emit(req, event, payload) {
    const io = req.app.get("io");
    if (io) io.emit(event, payload);
}


// ==========================================
// GET BOOKED SLOTS FOR A TURF ON A DATE - PUBLIC
// Returns the list of startTimes already taken so the
// client can grey them out. Used by the booking screen.
// ==========================================
router.get("/booked-slots", async (req, res) => {
    try {
        const { turf, date } = req.query;

        if (!turf || !date) {
            return res.status(400).json({
                message: "turf and date are required"
            });
        }

        const parsedDay = V.parseDay(String(date));
        if (!parsedDay || !mongoose.Types.ObjectId.isValid(turf)) {
            return res.status(400).json({ message: "A valid turf and date (YYYY-MM-DD) are required." });
        }

        const bookings = await Booking.find({
            turf,
            bookingDate: V.dayRange(parsedDay.date),
            status: { $ne: "Cancelled" }
        }).select("startTime endTime");

        // Every slot of the turf that any booking touches, written the way the website writes its slots, so a booking
        // saved with another time format (or one that spans two slots) still greys out the right buttons.
        const turfDoc = await Turf.findById(turf).select("openingTime closingTime slotDurationMinutes");
        const taken = new Set();
        bookings.forEach((b) => {
            const start = V.parseClock(b.startTime);
            if (start !== null) taken.add(V.toLabel(start));
        });
        if (turfDoc) {
            const { open, close, duration } = V.turfWindow(turfDoc);
            for (let t = open; t + duration <= close; t += duration) {
                if (bookings.some((b) => V.bookingOverlaps(b, t, t + duration, duration))) taken.add(V.toLabel(t));
            }
        }

        res.json({
            bookedSlots: [...taken],
            bookings
        });

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// CHECK TURF AVAILABILITY - PUBLIC
// ==========================================
router.get("/availability", async (req, res) => {
    try {
        const {
            turf,
            bookingDate,
            startTime,
            endTime
        } = req.query;

        if (!turf || !bookingDate || !startTime || !endTime) {
            return res.status(400).json({
                message: "turf, bookingDate, startTime and endTime are required"
            });
        }

        const parsedDay = V.parseDay(String(bookingDate));
        const start = V.parseClock(String(startTime));
        if (!parsedDay || start === null || !mongoose.Types.ObjectId.isValid(turf)) {
            return res.status(400).json({ message: "A valid turf, bookingDate and startTime are required." });
        }
        const turfForSlot = await Turf.findById(turf).select("openingTime closingTime slotDurationMinutes");
        const duration = V.turfWindow(turfForSlot).duration;
        const sameDay = await Booking.find({
            turf,
            bookingDate: V.dayRange(parsedDay.date),
            status: { $ne: "Cancelled" }
        }).select("startTime endTime");
        const existingBooking = sameDay.find((b) => V.bookingOverlaps(b, start, start + duration, duration));

        if (existingBooking) {
            return res.json({
                available: false,
                message: "Turf is already booked for this time."
            });
        }

        res.json({
            available: true,
            message: "Turf is available."
        });

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// PRICE QUOTE - PUBLIC
// Returns the authoritative price breakdown + split (no booking is made).
// ==========================================
router.post("/quote", async (req, res) => {
    try {
        const { turf, players, useFloodlight, equipment, addons, date, startTime } = req.body;

        const turfDoc = await Turf.findById(turf);
        if (!turfDoc) {
            return res.status(404).json({ message: "Turf not found" });
        }
        if (turfDoc.pricePerHour == null || turfDoc.pricePerHour <= 0) {
            return res.status(400).json({
                message: "Online pricing for this turf is not available yet. Please contact the venue to book.",
                pricingUnavailable: true,
                contactNumber: turfDoc.contactNumber || ""
            });
        }

        let addonLines = [];
        try {
            const resolved = await resolveAddons(addons, { date, startTime });
            addonLines = resolved.lines;
        } catch (e) {
            return res.status(e.status || 400).json({ message: safeMessage(e, "An add-on is unavailable.") });
        }

        const price = computeBookingPrice(turfDoc, {
            players,
            useFloodlight,
            equipment,
            addonLines
        });

        res.json({ turf: turfDoc._id, ...price });

    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});


// ==========================================
// MY BOOKINGS - PUBLIC (by contact email / phone)
// ==========================================
router.get("/mine", bookingLookupLimiter, async (req, res) => {
    try {
        const { email, phone } = req.query;
        const or = [];
        if (email) or.push({ contactEmail: String(email).trim().toLowerCase() });
        if (phone) {
            const rawPhone = String(phone).trim();
            const normalised = normalisePhone(rawPhone);
            or.push({ contactPhone: { $in: [...new Set([rawPhone, normalised].filter(Boolean))] } });
        }

        if (or.length === 0) {
            return res.json({ bookings: [] });
        }

        // Bookings made with a booking key are shown only to the holder of that key; bookings made before keys
        // existed are still found by phone / e-mail alone (unless BOOKING_LEGACY_PHONE_ACCESS=false).
        const filter = visibleTo({ $or: or }, readBookingKey(req));
        if (!filter) {
            return res.json({ bookings: [] });
        }

        const bookings = await Booking.find(filter)
            .populate("turf")
            .sort({ createdAt: -1 });

        const ids = bookings.map((b) => b._id);
        const addons = await AddonBooking.find({ booking: { $in: ids } }).lean();
        const byBooking = {};
        addons.forEach((a) => {
            (byBooking[String(a.booking)] = byBooking[String(a.booking)] || []).push(a);
        });

        const now = Date.now();
        res.json({
            cancelWindowHours: SELF_CANCEL_WINDOW_HOURS,
            bookings: bookings.map((b) => {
                const start = slotStartMs(b);
                return {
                    ...b.toObject(),
                    addons: byBooking[String(b._id)] || [],
                    payment: paymentSummary(b),
                    startsAt: start != null ? new Date(start).toISOString() : null,
                    isPast: start != null ? start < now : false,
                    canCancel:
                        b.status !== "Cancelled" &&
                        start != null &&
                        (start - now) / 3600000 >= SELF_CANCEL_WINDOW_HOURS
                };
            })
        });

    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});


// ==========================================
// CREATE BOOKING - PUBLIC
// The price is always recomputed on the server from the Turf record.
// ==========================================
router.post("/", requireBookingReady, async (req, res) => {
    try {
        const {
            user,
            turf,
            bookingDate: rawBookingDate,
            startTime: rawStartTime,
            endTime: rawEndTime,
            players,
            useFloodlight,
            equipment,
            addons,
            contact = {},
            paymentMethod,
            paymentPlan = "full",
            splitMembers = [],
            couponCode,
            status
        } = req.body;

        if (!turf || !rawBookingDate || !rawStartTime || !rawEndTime) {
            return res.status(400).json({
                message: "turf, bookingDate, startTime and endTime are required"
            });
        }

        if (!mongoose.Types.ObjectId.isValid(turf)) {
            return res.status(404).json({ message: "Turf not found" });
        }
        const turfDoc = await Turf.findById(turf);
        if (!turfDoc) {
            return res.status(404).json({ message: "Turf not found" });
        }
        if (turfDoc.pricePerHour == null || turfDoc.pricePerHour <= 0) {
            return res.status(400).json({
                message: "Online booking for this turf is not available yet. Please contact the venue directly.",
                pricingUnavailable: true,
                contactNumber: turfDoc.contactNumber || ""
            });
        }

        // --- Slot rules: a real day, a real time on this turf's slot grid inside its opening hours, not in the
        // past, and the turf must be switched on. The day is stored as UTC midnight and the times in one canonical
        // form, so nothing sent by the caller can slip past the clash checks below.
        const slot = V.validateSlotRequest(turfDoc, {
            bookingDate: rawBookingDate,
            startTime: rawStartTime,
            endTime: rawEndTime
        });
        if (!slot.ok) {
            return res.status(slot.status).json({
                message: slot.message,
                ...(slot.turfUnavailable ? { turfUnavailable: true } : {})
            });
        }
        const day = slot.day;
        const startTime = slot.startLabel;
        const endTime = slot.endLabel;

        if (!contact || !String(contact.name || "").trim() || !String(contact.phone || "").trim()) {
            return res.status(400).json({ message: "Your name and phone number are required to book." });
        }
        if (!V.validPhone(contact.phone)) {
            return res.status(400).json({ message: "Please enter a valid 10-digit Indian mobile number." });
        }
        if (String(contact.name).trim().length > 80) {
            return res.status(400).json({ message: "Please use a shorter name (80 characters at most)." });
        }
        // A blocked player cannot make a NEW booking. Existing bookings are never touched.
        if (await playerBlock.refuse(res, contact.phone, "booking")) return;
        if (paymentPlan === "split" && Array.isArray(splitMembers)) {
            const badMember = splitMembers.find(
                (member) => member && String(member.phone || "").trim() && !V.validPhone(member.phone)
            );
            if (badMember) {
                return res.status(400).json({ message: "Every teammate needs a valid 10-digit Indian mobile number." });
            }
        }

        // --- Double-booking guard, first line: any active booking that overlaps this slot on this day. This is
        // the friendly early answer. The database's unique slot index (see the create below) is what stops two
        // requests that arrive at the same instant.
        const sameDay = await Booking.find({
            turf,
            bookingDate: V.dayRange(day),
            status: { $ne: "Cancelled" }
        }).select("startTime endTime");
        const duration = slot.endMinutes - slot.startMinutes;
        if (sameDay.some((b) => V.bookingOverlaps(b, slot.startMinutes, slot.endMinutes, duration))) {
            return res.status(409).json({
                message: "This slot was just booked by someone else. Please pick another time."
            });
        }

        // --- Resolve + validate add-ons (availability + stock) BEFORE writing ---
        let addonLines = [];
        try {
            const resolved = await resolveAddons(addons, { date: day, startTime });
            addonLines = resolved.lines;
        } catch (e) {
            return res.status(e.status || 400).json({ message: safeMessage(e, "An add-on is unavailable.") });
        }

        const price = computeBookingPrice(turfDoc, { players, useFloodlight, equipment, addonLines });

        const linkedUserId = await linkUser({
            user,
            phone: contact.phone,
            email: contact.email
        });

        const contactName = String(contact.name || "").trim();
        const contactPhone = normalisePhone(contact.phone) || String(contact.phone || "").trim();
        const contactEmail = String(contact.email || "").trim().toLowerCase();

        const normalizedSplitMembers = paymentPlan === "split"
            ? splitMembers
                .filter((member) => member && String(member.phone || "").trim())
                .map((member) => ({
                    name: String(member.name || "").trim(),
                    phone: normalisePhone(member.phone) || String(member.phone).trim(),
                    gpayNumber: String(member.gpayNumber || "").trim(),
                    sendMethod: member.sendMethod === "gpay" ? "gpay" : "sms",
                    paid: false
                }))
            : [];
        const isSplit = paymentPlan === "split";
        if (isSplit && normalizedSplitMembers.length !== Math.max(0, price.players - 1)) {
            return res.status(400).json({
                message: `Split payment needs ${Math.max(0, price.players - 1)} teammate phone number(s).`
            });
        }

        // --- Coupon: validated and atomically claimed BEFORE the booking is
        // written, then given back if anything below fails.
        let discountAmount = 0;
        let appliedCoupon = null;
        const cleanCouponCode = String(couponCode || "").trim();
        if (cleanCouponCode) {
            try {
                const { coupon, discount } = await validateCoupon({
                    code: cleanCouponCode,
                    phone: contactPhone,
                    subtotal: price.totalAmount
                });
                if (!(await consumeCoupon(coupon, contactPhone))) {
                    return res.status(409).json({ message: "This coupon was just used. Please remove it and try again." });
                }
                appliedCoupon = coupon;
                discountAmount = discount;
            } catch (e) {
                return res.status(e.status || 400).json({ message: safeMessage(e) });
            }
        }
        const finalTotal = price.totalAmount - discountAmount;
        const finalPerPerson = Math.ceil(finalTotal / price.players);

        let booking;
        try {
        booking = await createWithSlot({
            user: linkedUserId,
            turf,
            bookingDate: day,
            startTime,
            endTime,
            players: price.players,
            perPersonAmount: finalPerPerson,
            baseAmount: price.baseAmount,
            floodlightApplied: price.floodlightApplied,
            floodlightAmount: price.floodlightAmount,
            equipmentSelected: price.equipmentSelected,
            equipmentAmount: price.equipmentAmount,
            addonsAmount: price.addonsAmount,
            couponCode: appliedCoupon ? appliedCoupon.code : "",
            discountAmount,
            totalAmount: finalTotal,
            contactName,
            contactPhone,
            contactEmail,
            paymentMethod: paymentMethod || "UPI",
            paymentPlan: isSplit ? "split" : "full",
            splitMembers: normalizedSplitMembers,
            splitPaymentStatus: isSplit ? "Pending" : "NotApplicable",
            status: isSplit || status === "Pending" ? "Pending" : "Confirmed",
            // Only the fingerprint of the caller's booking key is kept (empty when the caller sent none).
            bookingKeyHash: readBookingKey(req) ? hashBookingKey(readBookingKey(req)) : "",
            // Held until the booking is cancelled; the unique index refuses a second booking with the same key.
            slotKey: slot.slotKey,
            // From now on money is only counted when an admin records it (see the payments section below).
            paymentModel: "ledger",
            receivedTotal: 0,
            refundedTotal: 0
        });
        } catch (createErr) {
            if (appliedCoupon) await releaseCoupon(appliedCoupon, contactPhone).catch(() => {});
            if (isSlotTaken(createErr)) {
                return res.status(409).json({
                    message: "This slot was just booked by someone else. Please pick another time."
                });
            }
            throw createErr;
        }

        // --- Persist each add-on. Roll the whole booking back on any failure. ---
        let addonDocs = [];
        try {
            if (addonLines.length) {
                addonDocs = await AddonBooking.insertMany(
                    addonLines.map((l) => ({
                        user: linkedUserId,
                        turf,
                        booking: booking._id,
                        service: l.serviceId,
                        type: l.type,
                        serviceName: l.name,
                        bookingDate: day,
                        startTime,
                        endTime: endTime || startTime,
                        unitPrice: l.unitPrice,
                        quantity: l.quantity,
                        lineTotal: l.lineTotal,
                        contactName,
                        contactPhone,
                        contactEmail,
                        status: "Confirmed"
                    }))
                );
            }
        } catch (e) {
            await AddonBooking.deleteMany({ booking: booking._id });
            await Booking.deleteOne({ _id: booking._id });
            if (appliedCoupon) await releaseCoupon(appliedCoupon, contactPhone).catch(() => {});
            return res.status(500).json({ message: "Could not attach add-ons." });
        }

        const populated = await booking.populate("turf");

        emit(req, "booking:created", {
            _id: booking._id,
            turf: String(turf),
            bookingDate: day.toISOString(),
            startTime
        });

        if (addonDocs.length) {
            emit(req, "addon:booked", { booking: String(booking._id), turf: String(turf), bookingDate: day.toISOString(), startTime });
        }

        res.status(201).json({
            message: "Booking created successfully",
            booking: populated,
            addons: addonDocs
        });

        await notifyOwner("NEW_BOOKING", turfDoc, booking);

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// GET ALL BOOKINGS - ADMIN ONLY
// ==========================================
router.get("/", protect, requirePermission("bookings.view"), async (req, res) => {
    try {
        // Optional paging (?page=1&limit=50, at most 200 a page); the total is in the X-Total-Count header. Without
        // them the reply is the whole list, exactly as before.
        const paged = req.query.limit !== undefined || req.query.page !== undefined;
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
        const page = Math.min(1000, Math.max(1, parseInt(req.query.page, 10) || 1));
        let query = Booking.find()
            .populate("user")
            .populate("turf")
            .sort({ createdAt: -1, _id: 1 });
        if (paged) {
            query = query.skip((page - 1) * limit).limit(limit);
            res.set("X-Total-Count", String(await Booking.countDocuments()));
        }
        const bookings = await query;

        res.status(200).json(bookings.map((b) => ({ ...b.toObject(), payment: paymentSummary(b) })));

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// PAYMENTS (P2)
// Money is counted only when an admin RECORDS it. Every payment or refund is one line in the booking's append-only
// ledger, added in the same database operation that updates the running totals (receivedTotal / refundedTotal), with
// the limits (never more than the price, never refund more than was received, never on a cancelled booking) checked
// inside that same operation. Two admins pressing the button at the same moment, or a double click, cannot overpay.
// ==========================================

const moneyExpr = {
    held: { $subtract: [{ $ifNull: ["$receivedTotal", 0] }, { $ifNull: ["$refundedTotal", 0] }] }
};

// Appends one payment/refund line and changes the totals in a single atomic update.
// Returns { ok:true, duplicate?:true } or { ok:false, status, message, code, maxAllowed? }.
async function appendLedgerEntry(bookingId, entry, admin, extra = {}) {
    const isPayment = entry.kind === "payment";
    const filter = { _id: bookingId };
    if (isPayment) {
        filter.status = { $ne: "Cancelled" };
        filter.$expr = { $lte: [{ $round: [{ $add: [moneyExpr.held, entry.amount] }, 2] }, { $round: ["$totalAmount", 2] }] };
    } else {
        filter.$expr = {
            $lte: [{ $round: [{ $add: [{ $ifNull: ["$refundedTotal", 0] }, entry.amount] }, 2] }, { $round: [{ $ifNull: ["$receivedTotal", 0] }, 2] }]
        };
    }
    if (entry.requestId) filter["payments.requestId"] = { $ne: entry.requestId };

    const line = {
        kind: entry.kind,
        amount: entry.amount,
        method: entry.method,
        payerPhone: entry.payerPhone || "",
        payerName: entry.payerName || "",
        reference: entry.reference || "",
        note: entry.note || "",
        source: extra.source || "admin",
        requestId: entry.requestId || "",
        recordedBy: { adminId: admin && mongoose.Types.ObjectId.isValid(admin.adminId) ? admin.adminId : null, email: (admin && admin.email) || "" },
        recordedAt: new Date()
    };

    const result = await Booking.updateOne(filter, {
        $push: { payments: line },
        $inc: { [isPayment ? "receivedTotal" : "refundedTotal"]: entry.amount },
        $set: { paymentModel: "ledger" }
    });
    if (result.matchedCount === 1 || result.modifiedCount === 1) return { ok: true };

    // Nothing changed: work out why, in the order a person would want to hear it.
    const current = await Booking.findById(bookingId).select("+payments");
    if (!current) return { ok: false, status: 404, message: "Booking not found.", code: "NOT_FOUND" };
    if (entry.requestId && (current.payments || []).some((p) => p.requestId === entry.requestId)) return { ok: true, duplicate: true };
    if (isPayment && current.status === "Cancelled") {
        return { ok: false, status: 409, message: "This booking is cancelled, so a payment cannot be recorded. If money was received earlier, record a refund instead.", code: "BOOKING_CANCELLED" };
    }
    if (isPayment) {
        const maxAllowed = Math.max(0, L.round2((Number(current.totalAmount) || 0) - L.netHeld(current)));
        return { ok: false, status: 409, message: maxAllowed > 0 ? `That is more than the amount still to pay (₹${maxAllowed}).` : "This booking is already fully paid.", code: maxAllowed > 0 ? "OVERPAYMENT" : "ALREADY_PAID", maxAllowed };
    }
    const maxAllowed = Math.max(0, L.round2((Number(current.receivedTotal) || 0) - (Number(current.refundedTotal) || 0)));
    return { ok: false, status: 409, message: maxAllowed > 0 ? `You can refund at most ₹${maxAllowed} for this booking.` : "There is no money left to refund for this booking.", code: "OVER_REFUND", maxAllowed };
}

const samePhone = (a, b) => (normalisePhone(a) || String(a || "").trim()) === (normalisePhone(b) || String(b || "").trim());

// After a payment or refund on a split booking: tick/untick each teammate from what they have actually paid, and move
// the booking to Confirmed once the whole price has been received. Every step is conditional, so repeating it is safe.
async function syncSplitState(bookingId) {
    const b = await Booking.findById(bookingId).select("+payments");
    if (!b || b.paymentPlan !== "split") return b;
    const total = L.round2(Number(b.totalAmount) || 0);
    const held = L.netHeld(b);
    const covered = held >= total;
    const share = Number(b.perPersonAmount) || 0;
    const paidBy = {};
    (b.payments || []).forEach((p) => {
        const key = normalisePhone(p.payerPhone) || p.payerPhone;
        if (!key) return;
        paidBy[key] = L.round2((paidBy[key] || 0) + (p.kind === "payment" ? p.amount : -p.amount));
    });
    for (const m of b.splitMembers) {
        const should = covered || (share > 0 && (paidBy[normalisePhone(m.phone) || m.phone] || 0) >= share);
        if (should === !!m.paid) continue;
        await Booking.updateOne(
            { _id: b._id },
            { $set: { "splitMembers.$[m].paid": should, "splitMembers.$[m].paidAt": should ? new Date() : null } },
            { arrayFilters: [{ "m.phone": m.phone, "m.paid": !should }] }
        );
    }
    if (covered) {
        await Booking.updateOne({ _id: b._id, status: "Pending" }, { $set: { status: "Confirmed" } });
        await Booking.updateOne({ _id: b._id, splitPaymentStatus: { $ne: "Completed" } }, { $set: { splitPaymentStatus: "Completed" } });
    } else {
        await Booking.updateOne({ _id: b._id, splitPaymentStatus: "Completed" }, { $set: { splitPaymentStatus: "Pending" } });
    }
    return Booking.findById(bookingId);
}

function publicEntry(p) {
    return {
        _id: p._id, kind: p.kind, amount: p.amount, method: p.method, payerPhone: p.payerPhone, payerName: p.payerName,
        reference: p.reference, note: p.note, source: p.source, recordedBy: (p.recordedBy && p.recordedBy.email) || "", recordedAt: p.recordedAt
    };
}

// Shared by "record a payment" and "mark a teammate's share paid".
async function recordPayment(req, res, booking, entry, { source = "admin", member = null } = {}) {
    const outcome = await appendLedgerEntry(booking._id, entry, req.admin, { source });
    if (!outcome.ok) {
        return res.status(outcome.status).json({ message: outcome.message, code: outcome.code, ...(outcome.maxAllowed !== undefined ? { maxAllowed: outcome.maxAllowed } : {}) });
    }
    const fresh = await syncSplitState(booking._id);
    const payment = paymentSummary(fresh);
    if (!outcome.duplicate) {
        const total = Number(fresh.totalAmount) || 0;
        emit(req, "booking:payment", { booking: String(fresh._id), status: fresh.status, amountPaid: payment.amountPaid, amountPending: payment.amountPending });
        if (fresh.paymentPlan === "split") {
            emit(req, "booking:split-payment", { booking: String(fresh._id), phone: entry.payerPhone, status: fresh.status, splitPaymentStatus: fresh.splitPaymentStatus });
            const turfDoc = await Turf.findById(fresh.turf);
            if (member || entry.payerPhone) {
                await notifyOwner("SPLIT_PAYMENT", turfDoc, fresh, { memberName: (member && (member.name || member.phone)) || entry.payerName || entry.payerPhone, amount: entry.amount });
            }
            if (L.netHeld(fresh) >= total) await notifyOwner("PAYMENT_COMPLETE", turfDoc, fresh);
        }
    }
    return res.status(outcome.duplicate ? 200 : 201).json({
        message: outcome.duplicate ? "This payment was already recorded." : "Payment recorded.",
        duplicate: !!outcome.duplicate,
        payment,
        booking: { ...fresh.toObject(), payment }
    });
}

// Record money received for a booking (pay-at-venue cash, UPI at the counter, a teammate's share, a part payment).
router.post("/:id/payments", protect, requirePermission("payments.record", { amount: true }), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "Booking not found." });
        const parsed = L.parseEntryBody(req.body, { kind: "payment" });
        if (!parsed.ok) return res.status(400).json({ message: parsed.message });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found." });

        const entry = parsed.entry;
        let member = null;
        const given = req.body && req.body.payerPhone;
        if (given !== undefined && given !== null && given !== "") {
            const phone = normalisePhone(given);
            if (!phone) return res.status(400).json({ message: "The payer's phone number is not valid." });
            entry.payerPhone = phone;
        } else {
            entry.payerPhone = normalisePhone(booking.contactPhone) || booking.contactPhone || "";
        }
        if (booking.paymentPlan === "split") {
            member = booking.splitMembers.find((m) => samePhone(m.phone, entry.payerPhone)) || null;
            if (!member && !samePhone(booking.contactPhone, entry.payerPhone)) {
                return res.status(400).json({ message: "That phone number is not the organiser or one of the invited teammates." });
            }
            if (!entry.payerName) entry.payerName = (member && member.name) || booking.contactName || "";
        } else if (!entry.payerName) {
            entry.payerName = booking.contactName || "";
        }
        return await recordPayment(req, res, booking, entry, { member });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// Record money given back (normally after a cancellation).
router.post("/:id/refunds", protect, requirePermission("payments.refund", { amount: true }), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "Booking not found." });
        const parsed = L.parseEntryBody(req.body, { kind: "refund" });
        if (!parsed.ok) return res.status(400).json({ message: parsed.message });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found." });
        const entry = parsed.entry;
        const given = req.body && req.body.payerPhone;
        entry.payerPhone = given ? normalisePhone(given) || "" : normalisePhone(booking.contactPhone) || booking.contactPhone || "";
        if (!entry.payerName) entry.payerName = booking.contactName || "";
        const outcome = await appendLedgerEntry(booking._id, entry, req.admin);
        if (!outcome.ok) {
            return res.status(outcome.status).json({ message: outcome.message, code: outcome.code, ...(outcome.maxAllowed !== undefined ? { maxAllowed: outcome.maxAllowed } : {}) });
        }
        const fresh = await syncSplitState(booking._id) || (await Booking.findById(booking._id));
        const payment = paymentSummary(fresh);
        if (!outcome.duplicate) emit(req, "booking:payment", { booking: String(fresh._id), status: fresh.status, amountPaid: payment.amountPaid, amountPending: payment.amountPending });
        return res.status(outcome.duplicate ? 200 : 201).json({
            message: outcome.duplicate ? "This refund was already recorded." : "Refund recorded.",
            duplicate: !!outcome.duplicate,
            payment,
            booking: { ...fresh.toObject(), payment }
        });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// Payment history of one booking, with a check that the totals match the lines.
router.get("/:id/payments", protect, requirePermission("payments.view"), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "Booking not found." });
        const booking = await Booking.findById(req.params.id).select("+payments");
        if (!booking) return res.status(404).json({ message: "Booking not found." });
        const entries = (booking.payments || []).map(publicEntry);
        const check = L.reconcile(booking, entries);
        res.json({
            booking: String(booking._id),
            status: booking.status,
            totalAmount: booking.totalAmount,
            ledger: L.isLedger(booking),
            payment: paymentSummary(booking),
            entries,
            consistent: L.isLedger(booking) ? check.consistent : true,
            claims: (booking.splitMembers || []).filter((m) => m.claimedAt && !m.paid).map((m) => ({ name: m.name, phone: m.phone, claimedAt: m.claimedAt }))
        });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// An older booking has no payment record; what it shows as "paid" was only a guess. An admin who knows the money really
// arrived can accept that amount once. It is added to the ledger as a "legacy-import" line.
router.post("/:id/payments/accept-legacy", protect, requirePermission("payments.acceptLegacy"), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ message: "Booking not found." });
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found." });
        if (L.isLedger(booking)) return res.status(409).json({ message: "This booking already has a payment record.", code: "ALREADY_LEDGER" });
        if (booking.status === "Cancelled") return res.status(409).json({ message: "This booking is cancelled.", code: "BOOKING_CANCELLED" });
        const guessed = inferredSummary(booking).amountPaid;
        if (!(guessed > 0)) return res.status(409).json({ message: "Nothing was shown as paid for this booking, so there is nothing to accept. Record the payment instead.", code: "NOTHING_TO_ACCEPT" });
        const note = L.parseEntryBody({ amount: guessed, note: req.body && req.body.note }, { kind: "payment" });
        if (!note.ok) return res.status(400).json({ message: note.message });
        const line = {
            kind: "payment", amount: guessed, method: "Other", payerPhone: normalisePhone(booking.contactPhone) || "", payerName: booking.contactName || "",
            reference: "", note: note.entry.note || "Accepted from the old payment status", source: "legacy-import", requestId: "",
            recordedBy: { adminId: mongoose.Types.ObjectId.isValid(req.admin && req.admin.adminId) ? req.admin.adminId : null, email: (req.admin && req.admin.email) || "" },
            recordedAt: new Date()
        };
        const result = await Booking.updateOne(
            { _id: booking._id, paymentModel: { $ne: "ledger" }, status: { $ne: "Cancelled" } },
            { $set: { paymentModel: "ledger", legacyAccepted: true }, $inc: { receivedTotal: guessed }, $push: { payments: line } }
        );
        if (result.matchedCount !== 1) return res.status(409).json({ message: "This booking changed while you were accepting it. Please reload and try again.", code: "CONFLICT" });
        const fresh = await syncSplitState(booking._id);
        const payment = paymentSummary(fresh);
        res.status(201).json({ message: "Accepted. The amount now counts as money received.", payment, booking: { ...fresh.toObject(), payment } });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// ==========================================
// SPLIT PAYMENTS
// The public page can only CLAIM "I have paid". A claim is not money: it changes no total, no status and no revenue.
// The admin sees it and records the payment (or uses "Mark paid", below) once the money has really arrived.
// ==========================================
const splitClaimLimiter = createRateLimiter({
    envKey: "RATE_LIMIT_SPLIT_CLAIM_MAX",
    defaultMax: 30,
    message: "Too many payment notices from your network."
});

router.post("/:id/split-payments", splitClaimLimiter, async (req, res) => {
    try {
        const phone = normalisePhone(req.body && req.body.phone) || String((req.body && req.body.phone) || "").trim();
        if (!phone) return res.status(400).json({ message: "Member phone is required." });
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ message: "Booking not found." });
        }
        const booking = await Booking.findById(req.params.id);
        if (!booking) return res.status(404).json({ message: "Booking not found." });
        if (booking.paymentPlan !== "split") {
            return res.status(400).json({ message: "This booking does not use split payment." });
        }
        if (booking.status === "Cancelled") {
            return res.status(400).json({ message: "This booking was cancelled." });
        }
        const member = booking.splitMembers.find((entry) => samePhone(entry.phone, phone));
        if (!member) return res.status(404).json({ message: "Split member not found." });
        if (member.paid) return res.status(400).json({ message: "This member has already paid." });

        alerts.raise("payment_claim", { targets: { booking: String(booking._id) }, dedupe: `${booking._id}:${booking.splitMembers.indexOf(member)}` });
        await Booking.updateOne(
            { _id: booking._id },
            { $set: { "splitMembers.$[m].claimedAt": new Date() } },
            { arrayFilters: [{ "m.phone": member.phone, "m.paid": false, "m.claimedAt": null }] }
        );
        const fresh = await Booking.findById(booking._id);
        const turfDoc = await Turf.findById(fresh.turf);
        await notifyOwner("SPLIT_PAYMENT", turfDoc, fresh, { memberName: `${member.name || member.phone} says they have paid (not yet confirmed)`, amount: fresh.perPersonAmount });
        return res.json({
            claimed: true,
            message: "Thanks! The venue will confirm your payment once it has been received.",
            booking: { ...fresh.toObject(), payment: paymentSummary(fresh) }
        });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// Admin confirms they have received a teammate's share. For a booking with a payment record this records that
// teammate's share (what is still unpaid of it) as a payment; the optional body {method, reference, amount, requestId}
// refines it. Older bookings (no payment record) keep the old behaviour: the teammate is only ticked as paid.
router.put("/:id/split/:phone/paid", protect, requirePermission("payments.record"), async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ message: "Booking not found." });
        }
        const booking = await Booking.findById(req.params.id).select("+payments");
        if (!booking) return res.status(404).json({ message: "Booking not found." });
        if (booking.paymentPlan !== "split") return res.status(400).json({ message: "This booking does not use split payment." });
        if (booking.status === "Cancelled") return res.status(400).json({ message: "This booking was cancelled." });

        const member = booking.splitMembers.find((m) => samePhone(m.phone, req.params.phone));
        if (!member) return res.status(404).json({ message: "Split member not found." });
        if (member.paid) return res.status(400).json({ message: "This member has already paid." });

        if (!L.isLedger(booking)) {
            // Older booking: there is no payment record to add to. Tick the teammate, once, atomically.
            const ticked = await Booking.updateOne(
                { _id: booking._id, status: { $ne: "Cancelled" } },
                { $set: { "splitMembers.$[m].paid": true, "splitMembers.$[m].paidAt": new Date() } },
                { arrayFilters: [{ "m.phone": member.phone, "m.paid": false }] }
            );
            if (ticked.modifiedCount !== 1) return res.status(400).json({ message: "This member has already paid." });
            let fresh = await Booking.findById(booking._id);
            const everyonePaid = fresh.splitMembers.length > 0 && fresh.splitMembers.every((m) => m.paid);
            await Booking.updateOne({ _id: fresh._id }, { $set: { splitPaymentStatus: everyonePaid ? "Completed" : "Pending", ...(everyonePaid ? { status: "Confirmed" } : {}) } });
            fresh = await Booking.findById(booking._id);
            emit(req, "booking:split-payment", { booking: String(fresh._id), phone: member.phone, status: fresh.status, splitPaymentStatus: fresh.splitPaymentStatus });
            const turfDoc = await Turf.findById(fresh.turf);
            await notifyOwner("SPLIT_PAYMENT", turfDoc, fresh, { memberName: member.name || member.phone, amount: fresh.perPersonAmount });
            if (everyonePaid) await notifyOwner("PAYMENT_COMPLETE", turfDoc, fresh);
            return res.json({ booking: { ...fresh.toObject(), payment: paymentSummary(fresh) } });
        }

        const total = L.round2(Number(booking.totalAmount) || 0);
        const pending = Math.max(0, L.round2(total - L.netHeld(booking)));
        const share = Math.min(Number(booking.perPersonAmount) || 0, pending);
        const body = { method: "Cash", ...(req.body && typeof req.body === "object" ? req.body : {}) };
        if (body.amount === undefined || body.amount === null || body.amount === "") body.amount = share;
        const parsed = L.parseEntryBody(body, { kind: "payment" });
        if (!parsed.ok) return res.status(pending <= 0 ? 409 : 400).json({ message: pending <= 0 ? "This booking is already fully paid." : parsed.message });
        const entry = parsed.entry;
        entry.payerPhone = normalisePhone(member.phone) || member.phone;
        entry.payerName = entry.payerName || member.name || "";
        if (!entry.requestId) {
            // One share per teammate: two admins pressing "Mark paid" together produce the same label, so the second
            // is recognised as a repeat. A refunded share may be paid again (the label moves on after each refund).
            const refunds = (booking.payments || []).filter((p) => p.kind === "refund" && samePhone(p.payerPhone, entry.payerPhone)).length;
            entry.requestId = `share-${entry.payerPhone}-${refunds}`;
        }
        return await recordPayment(req, res, booking, entry, { source: "split-share", member });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});

// Whether booking is switched on, and why not (the start-up check of the unique slot index). Admin only.
router.get("/safety-status", protect, requirePermission("system.view"), (req, res) => {
    const guard = req.app.get("bookingGuard");
    res.json(guard ? guard.status() : { ready: true, state: "no-guard", message: "No start-up check is configured." });
});


// ==========================================
// GET SINGLE BOOKING - ADMIN ONLY
// ==========================================
router.get("/:id", protect, requirePermission("bookings.view"), async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id)
            .populate("user")
            .populate("turf");

        if (!booking) {
            return res.status(404).json({
                message: "Booking not found"
            });
        }

        const addons = await AddonBooking.find({ booking: booking._id }).populate("service", "name type");
        res.status(200).json({ ...booking.toObject(), addons });

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// CANCEL BOOKING - ADMIN ONLY
// ==========================================
router.put("/:id/cancel", protect, requirePermission("bookings.cancel", { scope: { unless: "bookings.cancelAny", check: staffSameDayOnly } }), async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);

        if (!booking) {
            return res.status(404).json({
                message: "Booking not found"
            });
        }

        // Frees add-ons (photographer/coach slots, equipment stock) and gives
        // back any coupon that was used.
        const updatedBooking = await applyCancellation(req, booking);
        // Read the money position again: a payment may have been recorded a moment ago. Cancelling never refunds by
        // itself; money still held is reported as refundDue until an admin records the refund.
        const payment = paymentSummary(await Booking.findById(booking._id));

        res.json({
            message: "Booking cancelled successfully",
            booking: updatedBooking,
            payment,
            refundDue: payment.refundDue
        });

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// ==========================================
// CONFIRM A PENDING BOOKING - ADMIN ONLY
// ==========================================
router.put("/:id/confirm", protect, requirePermission("bookings.confirm"), async (req, res) => {
    try {
        const booking = await Booking.findById(req.params.id);
        if (!booking) {
            return res.status(404).json({ message: "Booking not found" });
        }
        if (booking.status === "Cancelled") {
            return res.status(400).json({ message: "A cancelled booking can't be confirmed." });
        }
        booking.status = "Confirmed";
        await booking.save();
        res.json({ message: "Booking confirmed", booking });
    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});


// ==========================================
// CANCEL MY BOOKING - PUBLIC (verified by the booking's phone number)
// Allowed until SELF_CANCEL_WINDOW_HOURS before the slot starts.
// ==========================================
router.put("/:id/cancel-mine", bookingCancelLimiter, async (req, res) => {
    try {
        const phone = normalisePhone(req.body && req.body.phone);
        if (!phone) {
            return res.status(400).json({ message: "Enter the mobile number used for this booking." });
        }
        if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
            return res.status(404).json({ message: "Booking not found" });
        }

        const booking = await Booking.findById(req.params.id).select("+bookingKeyHash");
        // Same message for "not found" and "not yours" so ids can't be probed. A booking made with a booking key
        // also needs that key; older bookings are still cancelled with the phone number alone.
        if (
            !booking ||
            (normalisePhone(booking.contactPhone) || booking.contactPhone) !== phone ||
            !mayAct(booking, readBookingKey(req))
        ) {
            return res.status(404).json({ message: "Booking not found for this mobile number." });
        }
        if (booking.status === "Cancelled") {
            return res.status(400).json({ message: "This booking is already cancelled." });
        }

        const start = slotStartMs(booking);
        if (start != null) {
            const hoursLeft = (start - Date.now()) / 3600000;
            if (hoursLeft < 0) {
                return res.status(400).json({ message: "This booking is already in the past." });
            }
            if (hoursLeft < SELF_CANCEL_WINDOW_HOURS) {
                return res.status(400).json({
                    message: `Bookings can only be cancelled online up to ${SELF_CANCEL_WINDOW_HOURS} hours before the slot. Please call the venue.`
                });
            }
        }

        const saved = await applyCancellation(req, booking);
        const payment = paymentSummary(await Booking.findById(booking._id));
        res.json({
            message: payment.refundDue > 0
                ? `Booking cancelled. The slot is open for others again. The venue will contact you about your refund of ₹${payment.refundDue}.`
                : "Booking cancelled. The slot is open for others again.",
            booking: saved,
            refundDue: payment.refundDue
        });

    } catch (error) {
        res.status(500).json({ message: safeMessage(error) });
    }
});


module.exports = router;
