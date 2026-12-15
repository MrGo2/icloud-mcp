/**
 * Date formatting utilities
 */

const config = require('../config');

/**
 * Format date for display
 */
function formatDate(date, options = {}) {
  const d = date instanceof Date ? date : new Date(date);

  const defaultOptions = {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: config.DEFAULTS.TIMEZONE,
    ...options
  };
  if (defaultOptions.hour && !Object.hasOwn(options, 'timeZoneName')) defaultOptions.timeZoneName = 'short';
  return d.toLocaleString(config.DEFAULTS.DATE_FORMAT, defaultOptions);
}

/**
 * Format date for iCalendar (YYYYMMDDTHHMMSS format)
 */
function formatICalDate(date) {
  const d = date instanceof Date ? date : new Date(date);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/**
 * Parse ISO date string
 */
function parseDate(dateStr) {
  return new Date(dateStr);
}

/**
 * Get date range for calendar queries
 */
function getDateRange(daysAhead = 30) {
  const start = new Date();
  const end = new Date();
  end.setDate(end.getDate() + daysAhead);

  return { start, end };
}

/**
 * Format relative date (today, yesterday, etc.)
 */
function formatRelative(date) {
  const d = date instanceof Date ? date : new Date(date);
  const now = new Date();
  // Compare calendar days in the display zone, including 23/25-hour days.
  const day = new Intl.DateTimeFormat('en-US', {
    timeZone: config.DEFAULTS.TIMEZONE, year: 'numeric', month: 'numeric', day: 'numeric'
  });
  function dayNumber(value) {
    const parts = Object.fromEntries(day.formatToParts(value).map(p => [p.type, p.value]));
    return Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000;
  }
  if (!Number.isFinite(d.getTime())) return formatDate(d);
  const diff = dayNumber(now) - dayNumber(d);
  if (diff >= 0 && diff < 7) {
    const locale = config.DEFAULTS.DATE_FORMAT;
    const label = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-diff, 'day');
    return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
  }

  return formatDate(d, { hour: undefined, minute: undefined });
}

module.exports = {
  formatDate,
  formatICalDate,
  parseDate,
  getDateRange,
  formatRelative
};
