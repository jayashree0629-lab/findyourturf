const express = require("express");
const mongoose = require("mongoose");
const Event = require("../models/Event");
const Tournament = require("../models/Tournament");
const Registration = require("../models/Registration");
const seats = require("../utils/registrationSeats");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { safeMessage } = require("../utils/httpErrors");

const router = express.Router();

function isValidObjectId(id) {
  return (
    mongoose.Types.ObjectId.isValid(id) &&
    new mongoose.Types.ObjectId(id).toString() === String(id)
  );
}

// Fields the server keeps itself: a request can never set them (the seat count, and the archive marks).
const SERVER_FIELDS = ["registrationsCount", "deletedAt", "deletedBy", "_id", "__v", "createdAt", "updatedAt"];
function eventBody(body) {
  const clean = body && typeof body === "object" && !Array.isArray(body) ? { ...body } : {};
  for (const field of SERVER_FIELDS) delete clean[field];
  return clean;
}

router.post("/", protect, requirePermission("events.manage"), async (req, res) => {
  try {
    const event = await Event.create(eventBody(req.body));

    const io = req.app.get("io");

    if (io) {
      io.emit("new-event", event);
    }

    res.status(201).json({
      success: true,
      message: "Event created successfully",
      event,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: safeMessage(error, "Failed to create event"),
    });
  }
});

router.get("/", async (req, res) => {
  try {
    const events = await Event.find({ deletedAt: null }).sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      count: events.length,
      events,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: safeMessage(error, "Failed to fetch events"),
    });
  }
});

router.get("/:id", async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findOne({ _id: req.params.id, deletedAt: null });

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    res.status(200).json({
      success: true,
      event,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: safeMessage(error, "Failed to fetch event"),
    });
  }
});

router.put("/:id", protect, requirePermission("events.manage"), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findOneAndUpdate({ _id: req.params.id, deletedAt: null }, eventBody(req.body), {
      new: true,
      runValidators: true,
    });

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const io = req.app.get("io");

    if (io) {
      io.emit("event-updated", event);
    }

    res.status(200).json({
      success: true,
      message: "Event updated successfully",
      event,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: safeMessage(error, "Failed to update event"),
    });
  }
});

// Deleting an event never deletes people's registrations.
//   * no registrations at all            -> the event is removed (as before)
//   * registrations exist                -> the event is ARCHIVED: hidden from the public lists and closed to new
//                                           registrations; every registration and its personal details are kept and stay
//                                           readable by admins (GET /api/admin/registrations/summary?includeArchived=true)
//   * live registrations (Pending, Confirmed or Waitlisted) exist -> refused (409 EVENT_HAS_REGISTRATIONS) unless the caller
//                                           adds ?confirm=archive, after an admin has seen the numbers
router.delete("/:id", protect, requirePermission("events.delete"), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: "Invalid event ID",
      });
    }

    const event = await Event.findOne({ _id: req.params.id, deletedAt: null });

    if (!event) {
      return res.status(404).json({
        success: false,
        message: "Event not found",
      });
    }

    const live = await Registration.countDocuments({ event: event._id, status: { $in: seats.LIVE_STATUSES } });
    if (live > 0 && req.query.confirm !== "archive") {
      const total = await Registration.countDocuments({ event: event._id });
      return res.status(409).json({
        success: false,
        code: "EVENT_HAS_REGISTRATIONS",
        message: `This event has ${live} live registration(s). They will not be deleted: the event can be archived instead (hidden from players, registrations kept). Send the request again with confirm=archive to do that.`,
        registrations: { live, total },
      });
    }

    // Close the event first (archive), so nobody can register while we look again.
    const by = { adminId: req.admin.adminId, email: req.admin.email };
    await Event.updateOne({ _id: event._id, deletedAt: null }, { $set: { deletedAt: new Date(), deletedBy: by } });
    const total = await Registration.countDocuments({ event: event._id });

    let archived = true;
    if (total === 0) {
      // Nothing to keep: remove it completely, as before.
      await Event.deleteOne({ _id: event._id });
      await Tournament.findOneAndDelete({ event: req.params.id });
      archived = false;
    }
    res.locals.auditDetail = archived ? `event archived, ${total} registration(s) kept` : "event deleted (no registrations)";

    const io = req.app.get("io");

    if (io) {
      io.emit("event-deleted", {
        id: req.params.id,
      });
    }

    res.status(200).json({
      success: true,
      message: archived ? "Event archived. Its registrations were kept." : "Event deleted successfully",
      archived,
      registrationsKept: archived ? total : 0,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: safeMessage(error, "Failed to delete event"),
    });
  }
});

// Bring an archived event back (owner / manager). Its registrations were never touched.
router.post("/:id/restore", protect, requirePermission("events.delete"), async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: "Invalid event ID" });
    }
    const event = await Event.findOneAndUpdate(
      { _id: req.params.id, deletedAt: { $type: "date" } },
      { $set: { deletedAt: null }, $unset: { deletedBy: "" } },
      { new: true }
    );
    if (!event) return res.status(404).json({ success: false, message: "No archived event with this id." });
    res.locals.auditDetail = "event restored";
    const io = req.app.get("io");
    if (io) io.emit("new-event", event);
    res.status(200).json({ success: true, message: "Event restored.", event });
  } catch (error) {
    res.status(500).json({ success: false, message: safeMessage(error, "Failed to restore event") });
  }
});

module.exports = router;
