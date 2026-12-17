// The calendar date (YYYY-MM-DD) of a moment in the visitor's OWN time zone.
// Date.prototype.toISOString() gives the UTC date, which is the previous day for anyone in India between
// 00:00 and 05:30: "today" and "tomorrow" would then book the wrong day.
export function toLocalISODate(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
