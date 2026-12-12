import { useCallback, useEffect, useRef, useState } from "react";
import {
  Routes,
  Route,
  Link,
  useNavigate,
  useParams
} from "react-router-dom";
import {
  Trophy,
  PlayCircle,
  ChevronLeft,
  ChevronRight,
  MapPin,
  Search,
  ArrowRight,
  Users,
  ArrowLeft,
  CalendarDays,
  Clock,
  Sparkles,
  ShieldCheck,
  ExternalLink,
  Flame,
  Ticket,
  Gift,
  MessageCircle,
  Shuffle,
  GraduationCap,
  Building2,
} from "lucide-react";

import "./App.css";
import "./ui.css";
import { getEvent, getEvents, getTournament } from "./services/api";
import { socket } from "./services/socket";
import { getEventImage } from "./utils/sportsImages";
import { isVisitorRegistered, getIdentity } from "./services/profile";
import { isRegistrationOpen, registrationClosedLabel } from "./utils/registration";

// Components
import Navbar from "./components/Navbar";
import BottomNav from "./components/BottomNav";
import SportCategoryCards from "./components/SportCategoryCards";
import EmptyState from "./components/EmptyState";

// Pages
import UserLiveMatches from "./pages/UserLiveMatches";
import Notifications from "./pages/Notifications";
import Profile from "./pages/Profile";
import PublicMatchScorecard from "./pages/PublicMatchScorecard";
import TournamentsPage from "./pages/TournamentsPage";
import BookTurf from "./pages/BookTurf";
import TurfDetails from "./pages/TurfDetails";
import Checkout from "./pages/Checkout";
import AddonsCatalog from "./pages/AddonsCatalog";
import QuickRegister from "./pages/QuickRegister";
import MyBookings from "./pages/MyBookings";
import FindPlayers from "./pages/FindPlayers";
import TeamChat from "./pages/TeamChat";
import Community from "./pages/Community";
import AutoTeams from "./pages/AutoTeams";
import Rewards from "./pages/Rewards";
import ZonePage from "./pages/ZonePage";
import HelpCenter from "./pages/HelpCenter";

const REGISTRATION_FORM_URL =
  "https://docs.google.com/forms/d/e/1FAIpQLScxnTEoxYDsNd24k4q-mniTvw3c9gpMUzwbNRoiTaqebZk4ig/viewform";

function useEvents({ logResponseLength = false } = {}) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  async function loadEvents() {
    try {
      setLoading(true);
      setError("");
      const data = await getEvents();
      const eventList = Array.isArray(data) ? data : [];
      if (logResponseLength && import.meta.env.DEV) {
        console.info(`[Upcoming tournaments] API returned ${eventList.length} events`);
      }
      setEvents(eventList);
    } catch (err) {
      console.error(err);
      setError(err.message || "Unable to load tournaments.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadEvents();

    const handleNewEvent = (event) => {
      setEvents((current) => {
        if (current.some((item) => item._id === event._id)) {
          return current;
        }
        return [event, ...current];
      });
    };

    const handleUpdatedEvent = (updatedEvent) => {
      setEvents((current) =>
        current.map((event) =>
          event._id === updatedEvent._id ? updatedEvent : event
        )
      );
    };

    const handleDeletedEvent = ({ id }) => {
      setEvents((current) => current.filter((event) => event._id !== id));
    };

    socket.on("new-event", handleNewEvent);
    socket.on("event-updated", handleUpdatedEvent);
    socket.on("event-deleted", handleDeletedEvent);

    return () => {
      socket.off("new-event", handleNewEvent);
      socket.off("event-updated", handleUpdatedEvent);
      socket.off("event-deleted", handleDeletedEvent);
    };
  }, []);

  return {
    events,
    loading,
    error,
    loadEvents,
  };
}

function greetingFor(name) {
  const h = new Date().getHours();
  const part = h < 5 ? "Good night" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  const first = (name || "").trim().split(/\s+/)[0];
  return first ? `${part}, ${first}.` : `${part}.`;
}

function HeroSection() {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState("");

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const q = searchQuery.trim();
    navigate(q ? `/turfs?q=${encodeURIComponent(q)}` : "/turfs");
  };

  return (
    <section className="fyt-hero-section">
      <img
        className="fyt-hero-background"
        src="/images/hero-pitch.webp"
        alt="Football players on a green pitch beneath stadium lights"
        loading="eager"
      />
      <div className="fyt-hero-overlay" aria-hidden="true" />
      <div className="fyt-container">
        <div className="fyt-hero-grid">
          <div className="fyt-hero-text">
            <p className="fyt-greeting">{greetingFor(getIdentity().name)}</p>
            <div className="fyt-hero-pill">
              <Flame size={14} className="fyt-flame-icon" />
              <span>Coimbatore&apos;s #1 Sports Turf Network</span>
            </div>

            <h1 className="fyt-hero-heading">
              Where are we playing <span>tonight?</span>
            </h1>

            <p className="fyt-hero-subheading">
              Discover upcoming tournaments, follow live scores, and find your next favorite sport to play.
            </p>

            {/* Prominent Search Bar */}
            <form onSubmit={handleSearchSubmit} className="fyt-hero-search-form">
              <div className="fyt-hero-search-box">
                <div className="fyt-hero-loc-badge">
                  <MapPin size={16} />
                  <span>Coimbatore</span>
                </div>
                <div className="fyt-hero-search-input-wrap">
                  <Search size={18} className="fyt-search-icon" />
                  <input
                    type="text"
                    placeholder="Search turf or area"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
                <button type="submit" className="fyt-hero-search-btn">
                  <span>Find Turfs</span>
                  <ArrowRight size={16} />
                </button>
              </div>
            </form>

            {/* Quick Stats Badges */}
            <div className="fyt-hero-stats">
              <div className="fyt-stat-item">
                <strong>10+</strong>
                <span>Verified Turfs</span>
              </div>
              <div className="fyt-stat-divider" />
              <div className="fyt-stat-item">
                <strong>100%</strong>
                <span>Instant Slots</span>
              </div>
              <div className="fyt-stat-divider" />
              <div className="fyt-stat-item">
                <strong>4.8 ★</strong>
                <span>Player Rating</span>
              </div>
            </div>

            <nav className="fyt-hero-quick-access" aria-label="Quick access">
              <Link to="/turfs" className="fyt-hero-quick-link">
                <span className="fyt-hero-quick-icon"><CalendarDays size={18} /></span>
                <span>Book a turf</span>
              </Link>
              <Link to="/tournaments" className="fyt-hero-quick-link">
                <span className="fyt-hero-quick-icon"><Trophy size={18} /></span>
                <span>Tournaments</span>
              </Link>
              <Link to="/live" className="fyt-hero-quick-link">
                <span className="fyt-hero-quick-icon"><PlayCircle size={18} /></span>
                <span>Live scores</span>
              </Link>
            </nav>
          </div>

          <div className="fyt-hero-visual">
            <div className="fyt-pitch-card">
              <div className="fyt-pitch-open-badge">
                <span className="fyt-pitch-live-dot" />
                <span>12 slots open tonight</span>
              </div>
              <svg
                className="fyt-pitch-svg"
                viewBox="0 0 640 420"
                role="img"
                aria-labelledby="fyt-pitch-title fyt-pitch-description"
                preserveAspectRatio="xMidYMid meet"
              >
                <title id="fyt-pitch-title">Animated football pitch</title>
                <desc id="fyt-pitch-description">A top-down football pitch with players and a moving ball.</desc>
                <defs>
                  <linearGradient id="fyt-pitch-turf" x1="0" x2="1" y1="0" y2="1">
                    <stop offset="0" stopColor="#28583B" />
                    <stop offset="1" stopColor="#14392A" />
                  </linearGradient>
                  <pattern id="fyt-pitch-stripes" width="72" height="72" patternUnits="userSpaceOnUse">
                    <rect width="36" height="72" fill="rgba(214,242,106,.035)" />
                  </pattern>
                </defs>
                <rect x="18" y="18" width="604" height="384" rx="28" fill="url(#fyt-pitch-turf)" />
                <rect x="18" y="18" width="604" height="384" rx="28" fill="url(#fyt-pitch-stripes)" />
                <g className="fyt-pitch-lines">
                  <rect x="44" y="44" width="552" height="332" rx="12" />
                  <line x1="320" y1="44" x2="320" y2="376" />
                  <circle cx="320" cy="210" r="63" />
                  <circle cx="320" cy="210" r="4" className="fyt-pitch-mark" />
                  <rect x="44" y="126" width="96" height="168" />
                  <rect x="500" y="126" width="96" height="168" />
                  <rect x="44" y="164" width="43" height="92" />
                  <rect x="553" y="164" width="43" height="92" />
                  <path d="M140 166 A54 54 0 0 1 140 254" />
                  <path d="M500 166 A54 54 0 0 0 500 254" />
                </g>
                <path
                  className="fyt-pitch-ball-route"
                  d="M96 320 C156 294 194 154 288 168 C382 182 396 302 502 276 C550 264 574 202 536 146"
                />
                <g className="fyt-pitch-players">
                  <circle cx="176" cy="112" r="10" />
                  <circle cx="250" cy="302" r="10" />
                  <circle cx="380" cy="106" r="10" />
                  <circle cx="420" cy="240" r="10" />
                  <circle cx="330" cy="322" r="10" />
                  <circle cx="520" cy="318" r="10" />
                </g>
                <g className="fyt-pitch-floodlights">
                  <circle cx="72" cy="72" r="12" />
                  <circle cx="568" cy="348" r="12" />
                  <path d="M72 84v34M568 336v-34" />
                </g>
              </svg>
              <span className="fyt-pitch-ball" aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function QuickActions() {
  const navigate = useNavigate();
  const quickAccess = [
    { label: "Tournaments", Icon: Trophy, to: "/tournaments" },
    { label: "Live Scores", Icon: PlayCircle, to: "/live" },
    { label: "Book Turf", Icon: CalendarDays, to: "/turfs" },
    { label: "Add-ons", Icon: Sparkles, to: "/addons" },
    { label: "Find Players", Icon: Users, to: "/players" },
    { label: "Auto Teams", Icon: Shuffle, to: "/teams" },
    { label: "Team Chat", Icon: MessageCircle, to: "/chat" },
    { label: "Student", Icon: GraduationCap, to: "/zones/student" },
    { label: "Corporate", Icon: Building2, to: "/zones/corporate" },
  ];
  const quickAccessImages = {
    Tournaments: "/images/tournaments.webp",
    "Live Scores": "/images/live-scores.webp",
    "Book Turf": "/images/book-turf.webp",
    "Add-ons": "/images/add-ons.webp",
    "Find Players": "/images/find-players.webp",
    "Auto Teams": "/images/auto-teams.webp",
    "Team Chat": "/images/team-chat.webp",
    Student: "/images/student.webp",
    Corporate: "/images/corporate.webp",
  };

  return (
    <section className="fyt-qa-section">
      <div className="fyt-container">
        <div className="fyt-section-header-row fyt-quick-access-heading">
          <div>
            <h2 className="fyt-section-title">Quick access</h2>
            <p>Everything the app does, one tap away.</p>
          </div>
        </div>
        <div className="fyt-quick-access-grid" aria-label="Quick access">
          {quickAccess.map(({ label, Icon, to }) => (
            <button
              key={label}
              className="fyt-quick-access-card is-active"
              onClick={() => navigate(to)}
            >
              <span className="fyt-quick-access-icon"><Icon size={20} /></span>
              <span className="fyt-quick-access-name">{label}</span>
              <span className="fyt-quick-access-photo" aria-hidden="true">
                <img src={quickAccessImages[label]} alt="" loading="lazy" />
              </span>
              {label === "Tournaments" && <span className="fyt-quick-access-tag">5 open</span>}
              {label === "Live Scores" && (
                <span className="fyt-quick-access-tag">
                  <span className="fyt-quick-access-live-dot" aria-hidden="true" />
                  Live
                </span>
              )}
              {label === "Add-ons" && <span className="fyt-quick-access-tag">New</span>}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function MoreSection() {
  const navigate = useNavigate();
  const sections = [
    { title: "My Bookings", detail: "View, share or cancel your games", icon: Ticket, to: "/bookings" },
    { title: "Rewards", detail: "Earn points and unlock coupons", icon: Gift, to: "/rewards" },
    { title: "Your Zone", detail: "Student & Corporate offers", icon: GraduationCap, to: "/zones/student" },
  ];

  return (
    <section className="fyt-section fyt-game-hub-section">
      <div className="fyt-container">
        <div className="fyt-section-header-row">
          <div>
            <h2 className="fyt-section-title">Your game hub</h2>
            <p className="fyt-home-section-subtitle">Stay on top of bookings, rewards and offers.</p>
          </div>
        </div>
        <div className="fyt-x-more-grid">
          {sections.map(({ title, detail, icon: Icon, to }) => (
            <button key={title} className="fyt-x-more-card" onClick={() => navigate(to)}>
              <span className="fyt-x-more-icon"><Icon size={22} /></span>
              <span className="fyt-x-more-copy">
                <strong>{title}</strong>
                <em>{detail}</em>
              </span>
              <span className="fyt-x-more-arrow" aria-hidden="true">
                <ChevronRight size={16} />
              </span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function FeaturedTournamentAd() {
  const { events, loading } = useEvents();
  const [currentSlide, setCurrentSlide] = useState(0);
  const tournament = events.find((event) => {
    const name = (event.eventName || "").toLowerCase();
    return name.includes("one day") && name.includes("champion");
  }) || events[0];
  const slides = tournament
    ? [0, 1, 2].map((index) => ({
        image: getEventImage(tournament, index),
        eyebrow: `${tournament.sport || "SPORT"} • ONE DAY CHAMPIONSHIP`,
        headline: tournament.eventName,
        description: `${formatDate(tournament.eventDate)} • ${tournament.location || "Coimbatore"}`,
      }))
    : [];

  useEffect(() => {
    if (slides.length < 2) return undefined;
    const timer = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % slides.length);
    }, 5000);
    return () => clearInterval(timer);
  }, [slides.length]);

  if (loading || !tournament) return null;

  return (
    <section className="fyt-featured-tournament-ad">
      <div className="fyt-container">
        <div className="fyt-promo-slider fyt-featured-ad-slider">
          <img
            src={slides[currentSlide].image}
            alt={tournament.eventName}
            className="fyt-promo-bg"
            loading="lazy"
            onError={(e) => {
              e.currentTarget.src = "/images/cricket-practice.webp";
            }}
          />
          <div className="fyt-promo-scrim" />
          <div className="fyt-promo-content">
            <span className="fyt-promo-eyebrow">{slides[currentSlide].eyebrow}</span>
            <h3 className="fyt-promo-headline">{slides[currentSlide].headline}</h3>
            <p className="fyt-promo-desc">{slides[currentSlide].description}</p>
          </div>
          <div className="fyt-promo-pagination">
            {slides.map((_, index) => (
              <button
                key={index}
                className={`fyt-promo-dot ${index === currentSlide ? "active" : ""}`}
                onClick={() => setCurrentSlide(index)}
                aria-label={`Slide ${index + 1}`}
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function getTournamentDateBadge(date) {
  const value = new Date(date);
  if (!date || Number.isNaN(value.getTime())) {
    return { day: "--", month: "TBA" };
  }
  return {
    day: value.toLocaleDateString("en-IN", { day: "2-digit" }),
    month: value.toLocaleDateString("en-IN", { month: "short" }).toUpperCase(),
  };
}

function isRegistrationDeadlineNear(date) {
  if (!date) return false;
  const deadline = new Date(date);
  if (Number.isNaN(deadline.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  deadline.setHours(0, 0, 0, 0);
  return Math.ceil((deadline.getTime() - today.getTime()) / 86400000) <= 3;
}

function EventCard({ event, index = 0 }) {
  const navigate = useNavigate();
  const imageUrl = getEventImage(event, index);

  const displayTitle = event.eventName || "Tournament";
  const displayLocation = event.location || "Venue TBA";
  const displayDate = event.eventDate ? formatDate(event.eventDate) : "Date TBA";
  const registrationDeadline = event.registrationDeadline
    ? formatDate(event.registrationDeadline)
    : "Deadline TBA";
  const dateBadge = getTournamentDateBadge(event.eventDate);
  const deadlineNear = isRegistrationDeadlineNear(event.registrationDeadline);

  return (
    <article
      className="fyt-event-card fyt-home-tournament-card"
      onClick={() => navigate(`/tournaments/${event._id}`)}
      tabIndex={0}
      role="button"
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          navigate(`/tournaments/${event._id}`);
        }
      }}
    >
      <div className="fyt-ec-img-box">
        <div className="fyt-home-event-illustration" aria-hidden="true">
          <svg viewBox="0 0 320 160" focusable="false">
            <rect x="10" y="10" width="300" height="140" rx="8" />
            <path d="M160 10v140M10 80h300" />
            <circle cx="160" cy="80" r="25" />
            <circle cx="160" cy="80" r="3" />
            <path d="M10 48h32v64H10M310 48h-32v64h32" />
          </svg>
        </div>
        <img
          src={imageUrl}
          alt={`${event.sport || "Sports"} photo for ${displayTitle}`}
          loading="lazy"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
        <div className="fyt-ec-gradient-scrim" />
        <div className="fyt-ec-top-badges">
          <span className="fyt-ec-sport-badge">
            {event.sport || "Sport"}
          </span>
          <span className="fyt-home-event-status">Upcoming</span>
        </div>
        <div className="fyt-home-event-date-badge" aria-label={`Event date ${displayDate}`}>
          <strong>{dateBadge.day}</strong>
          <span>{dateBadge.month}</span>
        </div>
      </div>

      <div className="fyt-ec-content">
        <h3 className="fyt-ec-title" title={displayTitle}>
          {displayTitle}
        </h3>

        <div className="fyt-home-event-meta">
          <div className="fyt-home-event-meta-item">
            <CalendarDays size={14} /> <span>{displayDate}</span>
          </div>
          <div className="fyt-home-event-meta-item">
            <MapPin size={14} /> <span>{displayLocation}</span>
          </div>
          <div className="fyt-home-event-meta-item">
            <Users size={14} /> <span>Team size: {event.teamSize || "TBA"}</span>
          </div>
          <div className={`fyt-home-event-meta-item ${deadlineNear ? "is-deadline-near" : ""}`}>
            <Clock size={14} /> <span>Registration deadline: {registrationDeadline}</span>
          </div>
        </div>

        <div className="fyt-event-prize-grid" aria-label="Tournament prizes">
          {[
            ["1st prize", event.firstPrize],
            ["2nd prize", event.secondPrize],
            ["3rd prize", event.thirdPrize],
          ].map(([label, amount]) => (
            <div className="fyt-event-prize" key={label}>
              <span>{label}</span>
              <strong>{formatCurrency(amount)}</strong>
            </div>
          ))}
        </div>

        <div className="fyt-home-event-actions">
          <button
            type="button"
            className="fyt-inline-register-btn"
            disabled={!isRegistrationOpen(event.status)}
            onClick={(e) => {
              e.stopPropagation();
              window.open(REGISTRATION_FORM_URL, "_blank", "noopener,noreferrer");
            }}
          >
            {isRegistrationOpen(event.status) ? "Register" : registrationClosedLabel(event.status)}
          </button>
          <Link
            className="fyt-event-details-link"
            to={`/tournaments/${event._id}`}
            onClick={(e) => e.stopPropagation()}
          >
            View details
          </Link>
        </div>
      </div>
    </article>
  );
}

function TournamentSliderSkeleton() {
  return (
    <article className="fyt-home-tournament-card fyt-home-tournament-skeleton" aria-hidden="true">
      <div className="fyt-home-skeleton-banner fyt-skeleton" />
      <div className="fyt-home-skeleton-content">
        <div className="fyt-skeleton-line title fyt-skeleton" />
        <div className="fyt-skeleton-line text fyt-skeleton" />
        <div className="fyt-skeleton-line text fyt-skeleton" />
        <div className="fyt-skeleton-line text fyt-skeleton" />
        <div className="fyt-home-skeleton-prizes fyt-skeleton" />
        <div className="fyt-home-skeleton-actions fyt-skeleton" />
      </div>
    </article>
  );
}

function UpcomingTournamentsSection() {
  const { events, loading, error, loadEvents } = useEvents({ logResponseLength: true });
  const navigate = useNavigate();
  const sliderRef = useRef(null);
  const [selectedSport, setSelectedSport] = useState("ALL");
  const [sliderProgress, setSliderProgress] = useState(0);
  const [canScrollPrevious, setCanScrollPrevious] = useState(false);
  const [canScrollNext, setCanScrollNext] = useState(false);
  const sportFilters = ["ALL", "Badminton", "Box Cricket", "Cricket", "Football", "Pickleball"];
  const upcomingEvents = events
    .filter((event) => ["upcoming", "published"].includes((event.status || "").trim().toLowerCase()))
    .slice()
    .sort((a, b) => {
      const dateA = a.eventDate ? new Date(a.eventDate).getTime() : NaN;
      const dateB = b.eventDate ? new Date(b.eventDate).getTime() : NaN;
      return (Number.isNaN(dateA) ? Infinity : dateA) - (Number.isNaN(dateB) ? Infinity : dateB);
    });
  const visibleEvents = upcomingEvents.filter(
    (event) => selectedSport === "ALL" || (event.sport || "").toLowerCase() === selectedSport.toLowerCase()
  );

  const updateSliderControls = useCallback(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    const maxScroll = Math.max(0, slider.scrollWidth - slider.clientWidth);
    setSliderProgress(maxScroll ? Math.min(1, slider.scrollLeft / maxScroll) : 0);
    setCanScrollPrevious(slider.scrollLeft > 3);
    setCanScrollNext(slider.scrollLeft < maxScroll - 3);
  }, []);

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return undefined;
    slider.scrollTo({ left: 0, behavior: "instant" });
    const frame = window.requestAnimationFrame(updateSliderControls);
    slider.addEventListener("scroll", updateSliderControls, { passive: true });
    window.addEventListener("resize", updateSliderControls);
    return () => {
      window.cancelAnimationFrame(frame);
      slider.removeEventListener("scroll", updateSliderControls);
      window.removeEventListener("resize", updateSliderControls);
    };
  }, [updateSliderControls, visibleEvents.length, loading, error, selectedSport]);

  function scrollSlider(direction) {
    const slider = sliderRef.current;
    if (!slider) return;
    const firstCard = slider.querySelector(".fyt-event-card, .fyt-home-tournament-skeleton");
    const step = firstCard ? firstCard.getBoundingClientRect().width + 18 : slider.clientWidth;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    slider.scrollBy({ left: direction * step, behavior });
  }

  function selectSport(sport) {
    setSelectedSport(sport);
    sliderRef.current?.scrollTo({ left: 0, behavior: "instant" });
    setSliderProgress(0);
    setCanScrollPrevious(false);
  }

  return (
    <section className="fyt-section fyt-tournaments-home-section">
      <div className="fyt-container">
        <div className="fyt-section-header-row">
          <div>
            <h2 className="fyt-section-title">Upcoming Tournaments</h2>
            <p className="fyt-home-section-subtitle">Join a cup, bring your squad, win the prize.</p>
          </div>
          <button className="fyt-btn-view-all" onClick={() => navigate("/tournaments")}>
            <span>View All</span>
            <ChevronRight size={16} />
          </button>
        </div>

        <div
          className="fyt-chips-scroll fyt-home-sport-filters"
          role="group"
          aria-label="Filter tournaments by sport"
        >
          {sportFilters.map((sport) => {
            const value = sport === "ALL" ? "All Sports" : sport;
            return (
              <button
                key={sport}
                type="button"
                className={`fyt-sport-chip ${selectedSport === sport ? "active" : ""}`}
                aria-pressed={selectedSport === sport}
                onClick={() => selectSport(sport)}
              >
                {value}
              </button>
            );
          })}
        </div>

        {loading ? (
          <div
            className="fyt-tournament-slider-track"
            ref={sliderRef}
            role="region"
            aria-label="Loading tournaments"
          >
            {[1, 2, 3].map((n) => <TournamentSliderSkeleton key={n} />)}
          </div>
        ) : error ? (
          <div className="fyt-events-error" role="alert">
            <p>{error}</p>
            <button type="button" onClick={loadEvents}>Retry</button>
          </div>
        ) : events.length === 0 ? (
          <EmptyState
            type="events"
            title="No tournaments scheduled"
            message="Upcoming tournaments will appear here when they are published."
          />
        ) : visibleEvents.length === 0 ? (
          <p className="fyt-tournament-slider-empty">
            {upcomingEvents.length === 0
              ? "There are no upcoming or published tournaments right now."
              : "No upcoming tournaments match this sport."}
          </p>
        ) : (
          <div
            className="fyt-tournament-slider-track"
            ref={sliderRef}
            onScroll={updateSliderControls}
            role="region"
            aria-label="Upcoming tournament cards"
          >
            {visibleEvents.map((event, idx) => (
              <EventCard key={event._id || idx} event={event} index={idx} />
            ))}
          </div>
        )}

        {!loading && !error && visibleEvents.length > 0 && (
          <div className="fyt-tournament-slider-controls">
            <div
              className="fyt-tournament-slider-progress"
              role="progressbar"
              aria-label="Tournament slider position"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(sliderProgress * 100)}
            >
              <span style={{ transform: `scaleX(${sliderProgress})` }} />
            </div>
            <div className="fyt-tournament-slider-arrows">
              <button
                type="button"
                aria-label="Previous tournaments"
                disabled={!canScrollPrevious}
                onClick={() => scrollSlider(-1)}
              >
                <ChevronLeft size={20} />
              </button>
              <button
                type="button"
                aria-label="Next tournaments"
                disabled={!canScrollNext}
                onClick={() => scrollSlider(1)}
              >
                <ChevronRight size={20} />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Home() {
  return (
    <div className="fyt-app-shell fyt-home-shell">
      <Navbar />

      <main className="fyt-main-content">
        {/* 1. Hero Discovery Area */}
        <HeroSection />

        {/* 2. Admin-published one-day championship promotion */}
        <FeaturedTournamentAd />

        {/* 3. Quick Action Cards */}
        <QuickActions />

        {/* 4. Admin-published one-day championship */}
        <UpcomingTournamentsSection />

        {/* 5. Sport Categories Explorer */}
        <section className="fyt-section fyt-sport-category-section">
          <div className="fyt-container">
            <div className="fyt-section-header-row">
              <div>
                <h2 className="fyt-section-title">Explore Sport Categories</h2>
                <p className="fyt-home-section-subtitle">Find the right court for your next game.</p>
              </div>
            </div>
            <SportCategoryCards />
          </div>
        </section>

        {/* 6. Game hub: bookings, rewards, community, zones */}
        <MoreSection />
      </main>

      <BottomNav />
    </div>
  );
}

function TournamentDetails() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [event, setEvent] = useState(null);
  const [tournament, setTournament] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState("Overview");

  useEffect(() => {
    let mounted = true;

    async function loadPage() {
      try {
        setLoading(true);
        setError("");

        const [eventData, tournamentData] = await Promise.all([
          getEvent(id),
          getTournament(id).catch(() => null),
        ]);

        if (!mounted) return;
        setEvent(eventData);
        setTournament(tournamentData);
      } catch (err) {
        if (mounted) {
          setError(err.message || "Unable to load tournament details.");
          setEvent(null);
        }
      } finally {
        if (mounted) {
          setLoading(false);
        }
      }
    }

    loadPage();

    const handleEventUpdated = (updatedEvent) => {
      if (String(updatedEvent?._id) === String(id)) {
        setEvent(updatedEvent);
      }
    };

    const handleEventDeleted = (deletedId) => {
      if (String(deletedId) === String(id)) {
        setError("This tournament has been deleted.");
        setEvent(null);
      }
    };

    const handleTournamentUpdated = (updatedTournament) => {
      const tournamentPayload = updatedTournament?.tournament || updatedTournament;
      const tournamentEventId =
        tournamentPayload?.event?._id || tournamentPayload?.event;
      if (String(tournamentEventId) === String(id)) {
        setTournament(tournamentPayload);
      }
    };

    socket.on("event-updated", handleEventUpdated);
    socket.on("event-deleted", handleEventDeleted);
    socket.on("tournament-updated", handleTournamentUpdated);
    socket.on("live-score-updated", handleTournamentUpdated);

    return () => {
      mounted = false;
      socket.off("event-updated", handleEventUpdated);
      socket.off("event-deleted", handleEventDeleted);
      socket.off("tournament-updated", handleTournamentUpdated);
      socket.off("live-score-updated", handleTournamentUpdated);
    };
  }, [id]);

  if (loading) {
    return (
      <div className="fyt-app-shell">
        <Navbar />
        <main className="fyt-main-content">
          <div className="fyt-container" style={{ padding: "60px 16px", textAlign: "center" }}>
            <div className="fyt-loading-spinner" />
            <p style={{ marginTop: 14, color: "var(--text-secondary)" }}>Loading tournament information...</p>
          </div>
        </main>
      </div>
    );
  }

  if (!event) {
    return (
      <div className="fyt-app-shell">
        <Navbar />
        <main className="fyt-main-content">
          <div className="fyt-container" style={{ padding: "60px 16px", textAlign: "center" }}>
            <h2>Tournament Not Found</h2>
            <p style={{ color: "var(--text-secondary)", margin: "12px 0 24px" }}>
              {error || "This tournament is no longer active."}
            </p>
            <button className="fyt-btn-primary" onClick={() => navigate("/tournaments")}>
              Back to Tournaments
            </button>
          </div>
        </main>
      </div>
    );
  }

  const displayImage = getEventImage(event, 0);

  return (
    <div className="fyt-app-shell">
      <Navbar />

      <main className="fyt-main-content" style={{ paddingBottom: 110 }}>
        <div className="fyt-container" style={{ maxWidth: 900 }}>
          {/* Back Navigation */}
          <div className="fyt-td-nav-bar">
            <button className="fyt-back-btn" onClick={() => navigate(-1)} aria-label="Go Back">
              <ArrowLeft size={18} />
              <span>Back</span>
            </button>
            <div className="fyt-pb-badge" style={{ margin: 0, background: "#ECFDF5", borderColor: "#A7F3D0", color: "#047857" }}>
              <ShieldCheck size={12} /> <span>{event.status || "AVAILABLE NOW"}</span>
            </div>
          </div>

          {/* Tournament Hero Card */}
          <div className="fyt-tourney-hero-card">
            <img
              src={displayImage}
              alt={event.eventName}
              className="fyt-thc-img"
              loading="lazy"
              onError={(e) => {
                e.currentTarget.src = "/images/cricket-practice.webp";
              }}
            />
            <div className="fyt-thc-scrim" />
            <div className="fyt-thc-body">
              <div className="fyt-thc-badge-row">
                <span className="fyt-thc-sport-badge">{event.sport || "Cricket"}</span>
                <span className="fyt-thc-status-badge fyt-tsc-active-status">
                  <ShieldCheck size={12} /> <span>{event.status || "REGISTRATION OPEN"}</span>
                </span>
              </div>
              <h1 className="fyt-thc-title">{event.eventName || "Tournament"}</h1>
              <div className="fyt-thc-meta-row">
                <span><MapPin size={14} /> {event.location || "Coimbatore"}</span>
                <span>•</span>
                <span><CalendarDays size={14} /> {event.eventDate ? formatDate(event.eventDate) : "Date TBA"}</span>
                <span>•</span>
                <span><Users size={14} /> {event.maxTeams || 16} Teams</span>
              </div>
            </div>
          </div>

          {/* Tabs Control */}
          <div className="fyt-card fyt-tourney-sheet-card" style={{ marginTop: 20 }}>
            <div className="fyt-tourney-tabs">
              {["Overview", "Rules", "Prizes", "Venue", "Contact"].map((tab) => (
                <button
                  key={tab}
                  className={`fyt-tourney-tab-btn ${activeTab === tab ? "active" : ""}`}
                  onClick={() => setActiveTab(tab)}
                >
                  {tab}
                </button>
              ))}
            </div>

            <div className="fyt-tourney-tab-content">
              {activeTab === "Overview" && (
                <>
                  <h3 className="fyt-card-heading">Key Information</h3>
                  <div className="fyt-info-grid-2" style={{ marginBottom: 24 }}>
                    <div className="fyt-info-stat-box">
                      <span className="fyt-isb-label"><Users size={14} /> Team Size</span>
                      <strong className="fyt-isb-val">{event.teamSize || "8 Players + 1 Impact"}</strong>
                    </div>

                    <div className="fyt-info-stat-box">
                      <span className="fyt-isb-label"><CalendarDays size={14} /> Tournament Date</span>
                      <strong className="fyt-isb-val">{event.eventDate ? formatDate(event.eventDate) : "TBA"}</strong>
                    </div>

                    <div className="fyt-info-stat-box">
                      <span className="fyt-isb-label"><Clock size={14} /> Registration Status</span>
                      <strong className="fyt-isb-val" style={{ color: "#D97706" }}>
                        {event.status || "Upcoming"}
                      </strong>
                    </div>

                    <div className="fyt-info-stat-box">
                      <span className="fyt-isb-label"><MapPin size={14} /> Location / Area</span>
                      <strong className="fyt-isb-val">{event.location || "Coimbatore"}</strong>
                    </div>
                  </div>

                  <h3 className="fyt-card-heading">Prize Pool</h3>
                  <div className="fyt-prize-cards-row">
                    <div className="fyt-prize-box gold">
                      <div className="fyt-pb-label"><Trophy size={16} /> 1st Prize</div>
                      <strong className="fyt-pb-amt">₹{event.firstPrize || 0}</strong>
                    </div>

                    <div className="fyt-prize-box silver">
                      <div className="fyt-pb-label"><Trophy size={16} /> 2nd Prize</div>
                      <strong className="fyt-pb-amt">₹{event.secondPrize || 0}</strong>
                    </div>

                    <div className="fyt-prize-box bronze">
                      <div className="fyt-pb-label"><Trophy size={16} /> 3rd Prize</div>
                      <strong className="fyt-pb-amt">₹{event.thirdPrize || 0}</strong>
                    </div>
                  </div>

                  <h3 className="fyt-card-heading" style={{ marginTop: 24 }}>About this Tournament</h3>
                  <p className="fyt-tourney-text">
                    {event.description || "Exciting tournament organized for sports players across Coimbatore."}
                  </p>

                  {event.keyHighlights && (
                    <>
                      <h3 className="fyt-card-heading" style={{ marginTop: 20 }}>Key Highlights</h3>
                      <p className="fyt-tourney-text">{event.keyHighlights}</p>
                    </>
                  )}

                  {tournament?.matches?.length > 0 && (
                    <>
                      <h3 className="fyt-card-heading" style={{ marginTop: 24 }}>
                        Live Tournament Scores
                      </h3>
                      <div className="fyt-tournament-score-list">
                        {tournament.matches.map((match) => (
                          <div className="fyt-tournament-score-row" key={match._id}>
                            <div>
                              <strong>{match.team1 || "Team A"}</strong>
                              <span>{match.team2 || "Team B"}</span>
                            </div>
                            <div className="fyt-tournament-score-values">
                              <strong>{match.team1Score ?? 0}/{match.team1Wickets ?? 0}</strong>
                              <span>vs</span>
                              <strong>{match.team2Score ?? 0}/{match.team2Wickets ?? 0}</strong>
                            </div>
                            <span className={`fyt-tournament-match-status ${String(match.status || "").toLowerCase()}`}>
                              {match.status || "Upcoming"}
                            </span>
                          </div>
                        ))}
                      </div>
                      {tournament.champion && (
                        <div className="fyt-tournament-champion">
                          <Trophy size={16} />
                          <span>Champion: <strong>{tournament.champion}</strong></span>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}

              {activeTab === "Rules" && (
                <div>
                  <h3 className="fyt-card-heading">Rules &amp; Regulations</h3>
                  <p className="fyt-tourney-text">
                    {event.rules || "Standard tournament rules apply. Umpire / Referee decision is final."}
                  </p>
                </div>
              )}

              {activeTab === "Prizes" && (
                <div>
                  <h3 className="fyt-card-heading">
                    Total Prize Pool: ₹{(event.firstPrize || 0) + (event.secondPrize || 0) + (event.thirdPrize || 0)}
                  </h3>
                  <div className="fyt-prize-cards-row" style={{ marginTop: 16 }}>
                    <div className="fyt-prize-box gold">
                      <div className="fyt-pb-label">1st Place</div>
                      <strong className="fyt-pb-amt">₹{event.firstPrize || 0}</strong>
                    </div>
                    <div className="fyt-prize-box silver">
                      <div className="fyt-pb-label">2nd Place</div>
                      <strong className="fyt-pb-amt">₹{event.secondPrize || 0}</strong>
                    </div>
                    <div className="fyt-prize-box bronze">
                      <div className="fyt-pb-label">3rd Place</div>
                      <strong className="fyt-pb-amt">₹{event.thirdPrize || 0}</strong>
                    </div>
                  </div>
                </div>
              )}

              {activeTab === "Venue" && (
                <div>
                  <h3 className="fyt-card-heading">{event.venueName || "Tournament Venue"}</h3>
                  <p className="fyt-tourney-text">
                    <MapPin size={16} style={{ verticalAlign: "middle", marginRight: 6 }} />
                    {event.location || "Coimbatore, Tamil Nadu"}
                  </p>
                </div>
              )}

              {activeTab === "Contact" && (
                <div>
                  <h3 className="fyt-card-heading">Organizer Contact Information</h3>
                  <p className="fyt-tourney-text">
                    For squad registration inquiries or sponsorship opportunities:<br />
                    <strong>{event.contactPhone || "+91 98765 43210"}</strong>
                  </p>
                </div>
              )}
            </div>

            {/* Registration Notice Banner */}
            <div
              className={`fyt-tourney-notice-banner ${isRegistrationOpen(event.status) ? "fyt-tourney-notice-active" : "fyt-tourney-notice-closed"}`}
              style={{ marginTop: 24 }}
            >
              <div className="fyt-tnb-icon">
                <ShieldCheck size={16} />
              </div>
              <div className="fyt-tnb-text">
                <strong>{isRegistrationOpen(event.status) ? (event.status || "REGISTRATION OPEN") : registrationClosedLabel(event.status)}</strong>
                <span>
                  {isRegistrationOpen(event.status)
                    ? "Complete the official Google Form to register your team."
                    : "This tournament is no longer accepting new registrations."}
                </span>
              </div>
            </div>

            {/* Registration CTA */}
            <div className="fyt-tourney-reg-cta-wrap">
              <button
                type="button"
                className="fyt-btn-primary fyt-btn-register"
                disabled={!isRegistrationOpen(event.status)}
                onClick={() => window.open("https://docs.google.com/forms/d/e/1FAIpQLScxnTEoxYDsNd24k4q-mniTvw3c9gpMUzwbNRoiTaqebZk4ig/viewform", "_blank", "noopener,noreferrer")}
              >
                <ExternalLink size={16} />
                <span>{isRegistrationOpen(event.status) ? "Register Now" : registrationClosedLabel(event.status)}</span>
              </button>
            </div>
          </div>
        </div>
      </main>

      <BottomNav />

    </div>
  );
}

function formatDate(date) {
  if (!date) return "-";
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return "-";
  return value.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function formatCurrency(amount) {
  const value = Number(amount);
  return `₹${Number.isFinite(value) ? value.toLocaleString("en-IN") : "0"}`;
}

function NotFound() {
  const navigate = useNavigate();
  return (
    <div className="fyt-app-shell">
      <Navbar />
      <main className="fyt-main-content" style={{ paddingBottom: 110 }}>
        <div className="fyt-container" style={{ maxWidth: 560, padding: "40px 16px" }}>
          <EmptyState
            type="error"
            title="We couldn't find that page"
            message="The link may be old or mistyped. Let's get you back to the game."
            actionLabel="Go to home"
            onAction={() => navigate("/")}
          />
        </div>
      </main>
      <BottomNav />
    </div>
  );
}

function App() {
  // Quick visitor registration gate — shown once per browser before any
  // route renders. Existing routes below are completely unchanged.
  const [visitorReady, setVisitorReady] = useState(() => isVisitorRegistered());

  if (!visitorReady) {
    return <QuickRegister onComplete={() => setVisitorReady(true)} />;
  }

  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/login" element={<QuickRegister onComplete={() => setVisitorReady(true)} />} />
      <Route path="/tournaments" element={<TournamentsPage />} />
      <Route path="/tournaments/:id" element={<TournamentDetails />} />
      <Route path="/events" element={<TournamentsPage />} />
      <Route path="/events/:id" element={<TournamentDetails />} />
      <Route path="/turfs" element={<BookTurf />} />
      <Route path="/turfs/:id" element={<TurfDetails />} />
      <Route path="/turfs/:id/checkout" element={<Checkout />} />
      <Route path="/addons" element={<AddonsCatalog />} />
      <Route path="/live" element={<UserLiveMatches />} />
      <Route path="/live/:id" element={<PublicMatchScorecard />} />
      <Route path="/notifications" element={<Notifications />} />
      <Route path="/profile" element={<Profile />} />
      <Route path="/bookings" element={<MyBookings />} />
      <Route path="/players" element={<FindPlayers />} />
      <Route path="/chat" element={<TeamChat />} />
      <Route path="/chat/:room" element={<TeamChat />} />
      <Route path="/community" element={<Community />} />
      <Route path="/teams" element={<AutoTeams />} />
      <Route path="/rewards" element={<Rewards />} />
      <Route path="/zones/:zone" element={<ZonePage />} />
      <Route path="/help" element={<HelpCenter />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default App;
