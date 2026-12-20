'use strict';

// Locate the first instant of a civil day, including midnight transitions
// that skip 00:00. Do not silently normalize a missing date into another day.
const formatters = new Map();
function midnight(day, timeZone) {
  const anchor = Date.parse(day + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(anchor)
      || new Date(anchor).toISOString().slice(0, 10) !== day) {
    throw new Error('Invalid all-day date.');
  }
  if (!formatters.has(timeZone)) {
    if (formatters.size >= 16) formatters.clear();
    formatters.set(timeZone, new Intl.DateTimeFormat('sv-SE', {
      year: 'numeric', month: '2-digit', day: '2-digit', timeZone
    }));
  }
  const formatter = formatters.get(timeZone);
  let low = anchor - 86400000;
  let high = anchor + 86400000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (formatter.format(mid) < day) low = mid + 1;
    else high = mid;
  }
  if (formatter.format(low) !== day) throw new Error('All-day date does not exist in the requested time zone.');
  return new Date(low);
}

module.exports = { midnight };
