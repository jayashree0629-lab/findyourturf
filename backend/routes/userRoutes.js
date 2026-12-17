const express = require("express");
const mongoose = require("mongoose");
const User = require("../models/User");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");
const { safeMessage } = require("../utils/httpErrors");
const { phoneFor, emailFor, canSeeContact } = require("../utils/playerPrivacy");

// Staff see phone numbers and e-mail addresses hidden; owners and managers see them in full (players.contact).
function forRole(user, role) {
    if (canSeeContact(role)) return user;
    const plain = typeof user.toObject === "function" ? user.toObject() : { ...user };
    return { ...plain, phone: phoneFor(role, plain.phone), email: emailFor(role, plain.email) };
}

const router = express.Router();

// User records hold names, e-mail addresses and phone numbers, so EVERY route
// here needs an admin login.
// Every route below checks the admin login AND the role (see utils/adminPermissions.js).

// CREATE USER
router.post("/", protect, requirePermission("players.manage"), async (req, res) => {
    try {
        const { name, email, phone } = req.body || {};

        if (!name || !email || !phone) {
            return res.status(400).json({
                message: "Name, email and phone are required"
            });
        }

        // Plain text only, so a request cannot smuggle a database query in.
        if (![name, email, phone].every((value) => typeof value === "string")) {
            return res.status(400).json({
                message: "Name, email and phone must be text"
            });
        }

        const existingUser = await User.findOne({ email });

        if (existingUser) {
            return res.status(400).json({
                message: "User with this email already exists"
            });
        }

        const user = new User({
            name,
            email,
            phone
        });

        const savedUser = await user.save();

        res.status(201).json({
            message: "User created successfully",
            user: savedUser
        });

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// GET ALL USERS
router.get("/", protect, requirePermission("players.view", { audit: true }), async (req, res) => {
    try {
        // Optional paging (?page=1&limit=50, at most 200 a page); the total is in the X-Total-Count header. Without
        // them the reply is the whole list, exactly as before.
        const paged = req.query.limit !== undefined || req.query.page !== undefined;
        let users;
        if (paged) {
            const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
            const page = Math.min(1000, Math.max(1, parseInt(req.query.page, 10) || 1));
            const [rows, total] = await Promise.all([
                User.find().sort({ createdAt: -1, _id: 1 }).skip((page - 1) * limit).limit(limit),
                User.countDocuments()
            ]);
            res.set("X-Total-Count", String(total));
            users = rows;
        } else {
            users = await User.find();
        }

        res.status(200).json(users.map((user) => forRole(user, req.admin.role)));

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});


// GET USER BY ID
router.get("/:id", protect, requirePermission("players.view"), async (req, res) => {
    try {
        const user = mongoose.isValidObjectId(req.params.id)
            ? await User.findById(req.params.id)
            : null;

        if (!user) {
            return res.status(404).json({
                message: "User not found"
            });
        }

        res.status(200).json(forRole(user, req.admin.role));

    } catch (error) {
        res.status(500).json({
            message: safeMessage(error)
        });
    }
});

module.exports = router;
