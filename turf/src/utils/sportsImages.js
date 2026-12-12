// High-resolution curated sports images with robust fallback system
export const SPORTS_IMAGES = {
  Football: [
    "/images/evening-turf.webp",
    "/images/players-action.webp",
    "/images/floodlights.webp",
  ],
  Cricket: [
    "/images/cricket-practice.webp",
    "/images/cricket-nets.webp",
    "/images/floodlights.webp",
  ],
  Badminton: [
    "/images/badminton-court.webp",
  ],
  Pickleball: [
    "/images/badminton-court.webp",
  ],
  Basketball: [
    "/images/players-action.webp",
  ],
  Tennis: [
    "/images/football-turf.webp",
  ],
  Default: [
    "/images/evening-turf.webp",
    "/images/cricket-practice.webp",
    "/images/players-action.webp",
  ]
};

export const SPORT_CATEGORIES = [
  {
    id: "Football",
    name: "Football",
    icon: "⚽",
    badge: "5v5 • 7v7",
    image: "/images/evening-turf.webp",
    color: "#1F3D2B"
  },
  {
    id: "Cricket",
    name: "Cricket",
    icon: "🏏",
    badge: "Box & Nets",
    image: "/images/cricket-practice.webp",
    color: "#C8643B"
  },
  {
    id: "Badminton",
    name: "Badminton",
    icon: "🏸",
    badge: "Wooden & Mat",
    image: "/images/badminton-court.webp",
    color: "#8FA58A"
  },
  {
    id: "Basketball",
    name: "Basketball",
    icon: "🏀",
    badge: "Full & Half Court",
    image: "/images/players-action.webp",
    color: "#C8643B"
  },
  {
    id: "Tennis",
    name: "Tennis",
    icon: "🎾",
    badge: "Synthetic Turf",
    image: "/images/evening-turf.webp",
    color: "#1F3D2B"
  }
];

export function getTurfImage(turf, index = 0) {
  // Prefer the turf's own gallery images from the database.
  const gallery = Array.isArray(turf?.images)
    ? turf.images.filter((u) => typeof u === "string" && u.startsWith("http"))
    : [];
  if (gallery.length) {
    return gallery[index % gallery.length];
  }
  if (turf?.image && typeof turf.image === "string" && turf.image.startsWith("http")) {
    return turf.image;
  }
  const sport = turf?.sportType || "Default";
  const pool = SPORTS_IMAGES[sport] || SPORTS_IMAGES.Default;
  const hash = (turf?.name || turf?._id || "").split("").reduce((acc, char) => acc + char.charCodeAt(0), 0);
  const selectedIndex = (hash + index) % pool.length;
  return pool[selectedIndex] || pool[0];
}

export function getEventImage(event, index = 0) {
  if (event?.eventImage && typeof event.eventImage === "string" && (event.eventImage.startsWith("http") || event.eventImage.startsWith("/"))) {
    return event.eventImage;
  }
  const isNightRiders = event?.eventName === "night riders";
  if (isNightRiders) return "/images/cricket-practice.webp";

  const sport = event?.sport || "Cricket";
  const pool = SPORTS_IMAGES[sport] || SPORTS_IMAGES.Cricket;
  const hash = (event?.eventName || event?._id || "").split("").reduce((acc, char) => acc + char.charCodeAt(0), 0);
  const selectedIndex = (hash + index) % pool.length;
  return pool[selectedIndex] || pool[0];
}
