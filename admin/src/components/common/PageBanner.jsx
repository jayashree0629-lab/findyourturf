import SmartImage from "./SmartImage";

export default function PageBanner({
  image,
  fallback,
  eyebrow,
  title,
  subtitle,
  action,
  compact = false,
}) {
  return (
    <section className={`page-photo-banner ${compact ? "compact" : ""}`}>
      <SmartImage
        src={image}
        fallback={fallback}
        fallbackLabel={title}
        alt=""
        eager
        wrapperClassName="page-photo-banner-media"
      />
      <div className="page-photo-banner-overlay" />
      <div className="page-photo-banner-content">
        {eyebrow && <span className="page-photo-banner-eyebrow">{eyebrow}</span>}
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {action && <div className="page-photo-banner-action">{action}</div>}
    </section>
  );
}
