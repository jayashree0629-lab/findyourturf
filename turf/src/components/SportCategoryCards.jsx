import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { SPORT_CATEGORIES } from "../utils/sportsImages";
import { ArrowRight } from "lucide-react";

const categoryVisuals = {
  Football: {
    badge: "5v5 · 7v7",
    image: "/images/sport-football.webp",
    alt: "Football pitch under floodlights",
  },
  Cricket: {
    badge: "Box & nets",
    image: "/images/sport-cricket.webp",
    alt: "Cricket batter playing on a field",
  },
  Badminton: {
    badge: "Wooden mat",
    image: "/images/sport-badminton.webp",
    alt: "Badminton player on an indoor court",
  },
  Basketball: {
    badge: "Full & half court",
    image: "/images/sport-basketball.webp",
    alt: "Basketball resting on a court",
  },
  Tennis: {
    badge: "Hard & clay",
    image: "/images/sport-tennis.webp",
    alt: "Tennis player on an outdoor court",
  },
};

export default function SportCategoryCards({ onSelectSport }) {
  const navigate = useNavigate();
  const carouselRef = useRef(null);

  useEffect(() => {
    const carousel = carouselRef.current;
    if (!carousel) return undefined;

    const mobileViewport = window.matchMedia("(max-width: 860px)");
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let pausedUntil = 0;
    let direction = 1;

    const moveCarousel = () => {
      if (
        !mobileViewport.matches ||
        reducedMotion.matches ||
        Date.now() < pausedUntil ||
        carousel.contains(document.activeElement)
      ) return;

      const bounds = carousel.getBoundingClientRect();
      if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) return;

      const maxScroll = Math.max(0, carousel.scrollWidth - carousel.clientWidth);
      if (maxScroll <= 1) return;

      const firstCard = carousel.querySelector(".fyt-sport-card");
      const gap = Number.parseFloat(window.getComputedStyle(carousel).columnGap) || 16;
      const step = (firstCard?.getBoundingClientRect().width || 0) + gap;
      if (carousel.scrollLeft >= maxScroll - 3) direction = -1;
      else if (carousel.scrollLeft <= 3) direction = 1;

      const target = Math.max(0, Math.min(maxScroll, carousel.scrollLeft + direction * step));
      if (target >= maxScroll - 3) direction = -1;
      else if (target <= 3) direction = 1;
      carousel.scrollTo({ left: target, behavior: "smooth" });
    };

    const pauseForInteraction = () => {
      pausedUntil = Date.now() + 4000;
    };

    const intervalId = window.setInterval(moveCarousel, 1000);
    carousel.addEventListener("pointerdown", pauseForInteraction);
    carousel.addEventListener("wheel", pauseForInteraction, { passive: true });
    carousel.addEventListener("focusin", pauseForInteraction);

    return () => {
      window.clearInterval(intervalId);
      carousel.removeEventListener("pointerdown", pauseForInteraction);
      carousel.removeEventListener("wheel", pauseForInteraction);
      carousel.removeEventListener("focusin", pauseForInteraction);
    };
  }, []);

  const handleCardClick = (sportName) => {
    if (onSelectSport) {
      onSelectSport(sportName);
    } else {
      navigate(`/turfs?sport=${encodeURIComponent(sportName)}`);
    }
  };

  return (
    <div className="fyt-sports-carousel" ref={carouselRef}>
      {SPORT_CATEGORIES.map((category) => {
        const visual = categoryVisuals[category.id] || {
          badge: category.badge,
          image: category.image,
          alt: `${category.name} court`,
        };

        return (
          <div
            key={category.id}
            className="fyt-sport-card"
            aria-label={`Explore ${category.name} turfs`}
            onClick={() => handleCardClick(category.name)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                handleCardClick(category.name);
              }
            }}
          >
            <img
              src={visual.image}
              alt={visual.alt}
              className="fyt-sc-img"
              loading="lazy"
            />
            <div className="fyt-sc-overlay" />
            <div className="fyt-sc-body">
              <div className="fyt-sc-badge">{visual.badge}</div>
              <div className="fyt-sc-title-row">
                <span className="fyt-sc-emoji">{category.icon}</span>
                <h4 className="fyt-sc-name">{category.name}</h4>
              </div>
              <div className="fyt-sc-cta">
                <span>Explore turfs</span>
                <ArrowRight size={13} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

