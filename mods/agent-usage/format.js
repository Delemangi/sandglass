function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function ago(at, now = Date.now()) {
  if (!at) return "never";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

/** Short countdown to a reset: 42m, 3h 12m, 4d 2h. */
export function resetIn(at, now = Date.now()) {
  if (!at) return "";
  const seconds = Math.round((at - now) / 1000);
  if (seconds <= 0) return "reset";
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const days = Math.floor(minutes / 1440);
  return `${days}d ${Math.floor((minutes % 1440) / 60)}h`;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

/** Local date and time, for tooltips: 2026-11-30 01:00. */
export function stamp(at) {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function until(at, now = Date.now()) {
  if (!at) return "";
  const seconds = Math.round((at - now) / 1000);
  if (seconds <= 0) return "now";
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return plural(Math.round(seconds / 60), "minute");
  if (seconds < 86400) return plural(Math.round(seconds / 3600), "hour");
  return plural(Math.round(seconds / 86400), "day");
}
