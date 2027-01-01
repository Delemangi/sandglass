// OpenCode Go's usage reply as a card's windows.
import { HOUR, makeWindow, MONTH, monthLength, WEEK } from './common.js';

const OPENCODE_LIMITS = [
  ['rolling', '5-hour', 5 * HOUR],
  ['weekly', 'Weekly', WEEK],
  ['monthly', 'Monthly', MONTH],
];

export const parseOpenCode = (body) => {
  const usage = body?.usage ?? body ?? {};
  const windows = [];
  let note = null;
  for (const [key, label, durationSec] of OPENCODE_LIMITS) {
    const meter = usage?.[key];
    if (typeof meter?.percent !== 'number') continue;
    if (meter.status && meter.status !== 'ok') {
      note =
        meter.status === 'rate-limited' ? 'Rate limited' : String(meter.status);
    }
    const window = makeWindow({
      durationSec:
        key === 'monthly' ? monthLength(meter.resetsAt) : durationSec,
      id: `opencode:${key}`,
      label,
      resetsAt: meter.resetsAt,
      used: meter.percent,
    });
    if (window) windows.push(window);
  }
  return { note, plan: null, windows };
};
