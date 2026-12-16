const { z } = require('zod');

const date = z.iso.date().refine(value => !value.startsWith('0000-'), 'Year must be positive');
const monthDay = z.string().regex(/^\d\d-\d\d$/).refine(value =>
  date.safeParse('2000-' + value).success, 'Expected a real month and day');
const boundary = z.union([monthDay, date]).optional();

const birthdayInput = {
  birthdayFrom: boundary.describe('First birthday to include, MM-DD or YYYY-MM-DD. Year ignored. Defaults to 01-01.'),
  birthdayTo: boundary.describe('Last birthday to include, MM-DD or YYYY-MM-DD. Year ignored. Defaults to 12-31. An earlier end wraps through New Year.')
};

function birthdayRange({ birthdayFrom, birthdayTo }) {
  if (!birthdayFrom && !birthdayTo) return undefined;
  return [(birthdayFrom || '01-01').slice(-5), (birthdayTo || '12-31').slice(-5)];
}

// Also embedded in the Contacts framework script. Compare civil dates, never instants.
function matchesBirthday(value, range) {
  if (!range) return true;
  const match = /^(?:(\d{4})-?|--)?(\d\d)-?(\d\d)(?:T.*)?$/.exec(value || '');
  if (!match) return false;
  const [, , month, day] = match;
  const days = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (!(day >= 1 && day <= days[Number(month)])) return false;
  const key = month + '-' + day;
  const [from, to] = range;
  return from <= to ? key >= from && key <= to : key >= from || key <= to;
}

const text = z.string().trim().min(1);
const label = text.optional().describe('Home, Work, Mobile or a custom label');
const entries = z.array(z.strictObject({ label, value: text })).optional();
const address = z.strictObject({
  label, street: text.optional(), city: text.optional(), state: text.optional(),
  zip: text.optional(), country: text.optional()
}).refine(({ label, ...parts }) => Object.values(parts).some(Boolean), 'An address needs at least one component');

const creationInput = {
  prefix: text.optional(), middleName: text.optional(), suffix: text.optional(),
  nickname: text.optional(), department: text.optional(),
  birthday: date.optional().describe('Gregorian birthday, YYYY-MM-DD'),
  anniversary: date.optional().describe('Gregorian anniversary, YYYY-MM-DD'),
  emails: entries.describe('Additional labelled email addresses'),
  phones: entries.describe('Additional labelled phone numbers'),
  addresses: z.array(address).optional(),
  urls: entries.describe('Labelled URLs'),
  relatedNames: entries.describe('Use the relationship as the label and the name as the value')
};

module.exports = { birthdayInput, birthdayRange, matchesBirthday, creationInput };
