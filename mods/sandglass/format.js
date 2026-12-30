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
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1_440) return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  const days = Math.floor(minutes / 1_440);
  return `${days}d ${Math.floor((minutes % 1_440) / 60)}h`;
};

// What is left of a limit: "42%", "<1%" for a last bit that would round to
// nothing, and ">99%" for a barely used one that would round to all of it.
export const percent = (left) => {
  if (left > 0 && left < 1) return '<1%';
  if (left >= 99.5 && left < 100) return '>99%';
  return `${Math.round(left)}%`;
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

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const DAY_MS = 86_400_000;

const dayStart = (at) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

// A date for tooltips, by the local clock: "Dec 12".
export const shortDate = (at) => {
  const d = new Date(at);
  return !at || Number.isNaN(d.getTime())
    ? ''
    : `${MONTHS[d.getMonth()]} ${d.getDate()}`;
};

// When a used-up limit is back, by the local clock, short enough for the bar's
// place: "22:40" today, "Fri 09:00" within a week, else "Dec 12".
export const backAt = (at, now = Date.now()) => {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '';
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const days = Math.round((dayStart(at) - dayStart(now)) / DAY_MS);
  if (days <= 0) return time;
  if (days < 7) return `${DAYS[d.getDay()]} ${time}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
};
