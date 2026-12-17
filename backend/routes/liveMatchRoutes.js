const express = require("express");
const router = express.Router();
const liveMatchController = require("../controllers/liveMatchController");
const protect = require("../middleware/authMiddleware");
const requirePermission = require("../middleware/requirePermission");

// Admin routes
router.post("/", protect, requirePermission("liveMatches.run"), liveMatchController.createMatch);
router.get("/admin", protect, requirePermission("liveMatches.run"), liveMatchController.getAdminMatches);
router.get("/admin/:id", protect, requirePermission("liveMatches.run"), liveMatchController.getMatchDetails);
router.post("/:id/state", protect, requirePermission("liveMatches.run", { audit: false }), liveMatchController.updateMatchState);
router.post("/:id/score", protect, requirePermission("liveMatches.run", { audit: false }), liveMatchController.scoreBall);
router.post("/:id/undo", protect, requirePermission("liveMatches.run", { audit: false }), liveMatchController.undoLastBall);
router.post("/:id/end-innings", protect, requirePermission("liveMatches.run", { audit: false }), liveMatchController.endInnings);
router.post("/:id/complete", protect, requirePermission("liveMatches.run"), liveMatchController.completeMatch);
router.put("/:id", protect, requirePermission("liveMatches.run"), liveMatchController.updateMatch);
router.delete("/:id", protect, requirePermission("liveMatches.delete"), liveMatchController.deleteMatch);

// User/Public routes
router.get("/live", liveMatchController.getLiveMatches);
router.get("/upcoming", liveMatchController.getUpcomingMatches);
router.get("/results", liveMatchController.getCompletedMatches);
router.get("/:id", liveMatchController.getMatchScorecard);

module.exports = router;
