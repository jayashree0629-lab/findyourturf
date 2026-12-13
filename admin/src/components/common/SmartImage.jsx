import { useState } from "react";

export default function SmartImage({
  src,
  alt = "",
  fallback = "/images/evening-turf.webp",
  fallbackLabel = "FindYourTurf",
  className = "",
  wrapperClassName = "",
  eager = false,
}) {
  const [failedSrc, setFailedSrc] = useState("");
  const normalizeSrc = (value) => {
    const raw = String(value || "").trim();
    if (!raw) return "";
    if (/^(file:|[a-zA-Z]:[\\/])/.test(raw)) return "";
    if (/^(data:|blob:|https?:)/i.test(raw)) return raw;
    if (raw.startsWith("/images/")) return raw;
    if (raw.startsWith("/")) {
      const base = import.meta.env?.DEV
        ? `${window.location.protocol}//${window.location.hostname}:5000`
        : (import.meta.env?.VITE_API_URL || "https://findyourturf-307m.onrender.com").replace(/\/+$/, "");
      return `${base}${raw}`;
    }
    if (/^(uploads?|images)\//i.test(raw)) {
      const base = import.meta.env?.DEV
        ? `${window.location.protocol}//${window.location.hostname}:5000`
        : (import.meta.env?.VITE_API_URL || "https://findyourturf-307m.onrender.com").replace(/\/+$/, "");
      return `${base}/${raw}`;
    }
    return raw;
  };

  const baseSrc = normalizeSrc(src);
  let currentSrc = baseSrc;
  if (failedSrc === baseSrc) currentSrc = fallback || "";
  if (failedSrc === fallback) currentSrc = "";

  if (!currentSrc) {
    return (
      <div className={`branded-image-placeholder ${wrapperClassName}`} role="img" aria-label={fallbackLabel}>
        <span className="branded-placeholder-mark">FT</span>
        <span className="branded-placeholder-label">{fallbackLabel}</span>
      </div>
    );
  }

  return (
    <div className={`smart-image ${wrapperClassName}`}>
      <img
        src={currentSrc}
        alt={alt}
        className={className}
        loading={eager ? "eager" : "lazy"}
        decoding="async"
        onError={() => setFailedSrc(currentSrc)}
      />
    </div>
  );
}
