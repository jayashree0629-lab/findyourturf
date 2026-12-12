const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const mongoose = require("mongoose");
const Event = require("../models/Event");

function exactTitlePattern(title) {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}$`, "i");
}

const events = [
  {
    eventName: "Coimbatore Champions Cup",
    sport: "Football",
    eventDate: new Date("2026-12-19T00:00:00"),
    teamSize: "7 players per team",
    location: "Peelamedu Arena, Coimbatore",
    registrationDeadline: new Date("2026-12-17T00:00:00"),
    firstPrize: 40000,
    secondPrize: 20000,
    thirdPrize: 10000,
    status: "Upcoming",
  },
  {
    eventName: "Kovai Box Cricket League",
    sport: "Box Cricket",
    eventDate: new Date("2026-12-27T00:00:00"),
    teamSize: "8 players per team",
    location: "Saravanampatti Turf",
    registrationDeadline: new Date("2026-12-24T00:00:00"),
    firstPrize: 30000,
    secondPrize: 15000,
    thirdPrize: 5000,
    status: "Upcoming",
  },
  {
    eventName: "New Year Night Cup",
    sport: "Football",
    eventDate: new Date("2026-12-31T00:00:00"),
    teamSize: "5 players per team",
    location: "RS Puram Turf",
    registrationDeadline: new Date("2026-12-28T00:00:00"),
    firstPrize: 20000,
    secondPrize: 10000,
    thirdPrize: 5000,
    status: "Upcoming",
  },
  {
    eventName: "Badminton Doubles Open",
    sport: "Badminton",
    eventDate: new Date("2027-01-02T00:00:00"),
    teamSize: "2 players per team",
    location: "Gandhipuram Courts",
    registrationDeadline: new Date("2026-12-30T00:00:00"),
    firstPrize: 10000,
    secondPrize: 5000,
    thirdPrize: 2500,
    status: "Upcoming",
  },
  {
    eventName: "Inter-College Cricket Cup",
    sport: "Cricket",
    eventDate: new Date("2027-01-16T00:00:00"),
    teamSize: "11 players per team",
    location: "Race Course Ground",
    registrationDeadline: new Date("2027-01-13T00:00:00"),
    firstPrize: 25000,
    secondPrize: 12000,
    thirdPrize: 5000,
    status: "Upcoming",
  },
  {
    eventName: "Pickleball Mixed Open",
    sport: "Pickleball",
    eventDate: new Date("2027-01-23T00:00:00"),
    teamSize: "2 players per team",
    location: "Singanallur Courts",
    registrationDeadline: new Date("2027-01-20T00:00:00"),
    firstPrize: 8000,
    secondPrize: 4000,
    thirdPrize: 2000,
    status: "Upcoming",
  },
];

async function seedTournaments() {
  let inserted = 0;
  let skipped = 0;

  try {
    if (!process.env.MONGODB_URI) {
      throw new Error("MONGODB_URI is not configured in backend/.env");
    }

    await mongoose.connect(process.env.MONGODB_URI);
    console.log("Connected to MongoDB.");

    for (const event of events) {
      const existing = await Event.exists({
        eventName: exactTitlePattern(event.eventName),
      });
      if (existing) {
        console.log(`Skipped existing tournament: ${event.eventName}`);
        skipped += 1;
        continue;
      }

      await Event.create(event);
      console.log(`Inserted tournament: ${event.eventName}`);
      inserted += 1;
    }

    console.log(`Tournament seed complete: ${inserted} inserted, ${skipped} skipped.`);
  } catch (error) {
    console.error("Tournament seed failed:", error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log("Disconnected from MongoDB.");
  }
}

seedTournaments();
