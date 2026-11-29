// Time labels for the panel: refresh age, reset countdowns and tooltip stamps.

export const ago = (at, now = Date.now()) => {
  if (!at) return 'never';
  const seconds = Math.max(0, Math.round((now - at) / 1_000));
  if (seconds < 60) return 'just now';
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h ago`;
  return `${Math.floor(seconds / 86_400)}d ago`;
};

// Short countdown to a reset: 42m, 3h 12m, 4d 2h.
export const resetIn = (at, now = Date.now()) => {
  if (!at) return '';
  const seconds = Math.round((at - now) / 1_000);
  if (seconds <= 0) return 'reset';
  if (seconds < 3_600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 1_440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const days = Math.floor(minutes / 1_440);
  return `${days}d ${Math.floor((minutes % 1_440) / 60)}h`;
};

const pad = (n) => String(n).padStart(2, '0');

// Local date and time, for tooltips: 2026-11-30 01:00.
export const stamp = (at) => {
  if (!at) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? ''
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
