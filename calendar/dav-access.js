'use strict';

const https = require('node:https');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const cloud = require('./caldav-client');
const mode = require('../mode');
const config = require('../config');

function check(ok) {
  if (!ok) throw new Error('Incomplete or unsafe CalDAV response.');
}

function trusted(raw) {
  check(typeof raw === 'string' && !/[\s\\?#\x00-\x1f\x7f]|%(?:2f|5c|25|2e|0.|1.|7f)|\/\.{1,2}(?:\/|$)/i.test(raw));
  const u = new URL(raw);
  check(u.protocol === 'https:' && /^(?:p\d+-)?caldav\.icloud\.com(?:\.cn)?$/.test(u.hostname)
    && !u.port && !u.username && !u.password && !u.pathname.includes('//'));
  return u;
}

function child(url, calendar) {
  const parent = trusted(calendar.url);
  const prefix = parent.pathname.replace(/\/?$/, '/');
  return parent.origin === url.origin && url.pathname.startsWith(prefix)
    && /^[^/]+$/.test(url.pathname.slice(prefix.length));
}

// Node fetch does not support every DAV verb. Never forward credentials via redirects.
function send(url, options, authorization) {
  const { method, headers, body } = options;
  const target = trusted(url);
  check(!mode.isLocalMode() && (!config.READ_ONLY || ['GET', 'OPTIONS', 'PROPFIND', 'REPORT'].includes(method)));
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('CalDAV request failed. Check the server state before retrying a write.'));
    const req = https.request(target, { method, headers: { ...headers, Authorization: authorization } }, res => {
      const chunks = [];
      let size = 0;
      res.on('error', fail);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) return res.destroy(new Error('Response too large'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          const status = res.statusCode;
          const data = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
          resolve(new Response(data, { status, headers: res.headers }));
        } catch { fail(); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('Timeout')), 30000);
    req.once('close', () => clearTimeout(timer));
    req.on('error', fail);
    req.end(body);
  });
}

const { CALDAV, children, one, leaf } = require('./dav-xml');
const strong = tag => typeof tag === 'string' && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag);
const xmlParser = new XMLParser({ ignoreAttributes: false, ignoreDeclaration: true,
  parseTagValue: false, trimValues: false });

function resources(xml, calendar) {
  check(!/<!DOCTYPE|<!ENTITY/i.test(xml) && XMLValidator.validate(xml) === true);
  const root = one({ value: xmlParser.parse(xml) }, 'multistatus');
  if (typeof root.value === 'string') {
    check(!root.value.trim());
    return [];
  }
  check(Object.keys(root.value).every(key => key.startsWith('@_') || key === '#text'
    || key.split(':').pop() === 'response') && !root.value['#text']?.trim());
  const seen = new Set();
  return children(root, 'response').map(row => {
    const href = leaf(one(row, 'href')).trim();
    const base = trusted(calendar.url);
    const url = trusted(href.startsWith('/') ? base.origin + href : href);
    check(child(url, calendar) && !seen.has(url.href) && !children(row, 'status').length);
    seen.add(url.href);
    const tags = [], entries = [];
    for (const part of children(row, 'propstat')) {
      check(/^HTTP\/[\d.]+ 200\b/.test(leaf(one(part, 'status')).trim()));
      const prop = one(part, 'prop');
      tags.push(...children(prop, 'getetag'));
      entries.push(...children(prop, 'calendar-data', CALDAV));
    }
    check(tags.length === 1 && entries.length === 1);
    const data = leaf(entries[0]);
    const etag = leaf(tags[0]);
    check(data.trim() && strong(etag));
    return { url: url.href, data, etag };
  });
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

async function discover() {
  check(!mode.isLocalMode());
  const client = await cloud.getClient();
  const { homeUrl, principalUrl } = client.account;
  trusted(homeUrl);
  if (principalUrl) trusted(principalUrl);
  const auth = new Headers(client.authHeaders).get('authorization');
  check(auth && auth.startsWith('Basic '));
  const calendars = await client.fetchCalendars();
  for (const cal of calendars) trusted(cal.url);
  const request = (url, options) => send(url, options, auth);
  async function event(raw) {
    const url = trusted(raw);
    const matches = calendars.filter(cal => child(url, cal));
    check(matches.length === 1);
    const response = await request(url.href, { method: 'GET' });
    const etag = response.headers.get('etag');
    check(response.status === 200 && strong(etag));
    const data = await response.text();
    check(data.trim());
    return { url: url.href, calendar: matches[0], data, etag };
  }
  async function query(calendar, start, end) {
    check(calendars.includes(calendar) && start < end);
    const range = '<c:time-range start="' + stamp(Math.floor(+start / 1000) * 1000)
      + '" end="' + stamp(Math.ceil(+end / 1000) * 1000) + '"/>';
    const body = '<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
      + '<d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">'
      + '<c:comp-filter name="VEVENT">' + range + '</c:comp-filter></c:comp-filter></c:filter></c:calendar-query>';
    const response = await request(calendar.url, {
      method: 'REPORT', headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body
    });
    check(response.status === 207);
    return resources(await response.text(), calendar);
  }
  return { client, calendars, homeUrl, principalUrl, email: client.credentials.username, request, event, query };
}

async function connect() {
  try { return await discover(); } catch (error) {
    if (error.message === 'UNAUTHORIZED') throw new Error('UNAUTHORIZED');
    throw new Error('Cannot verify iCloud calendar discovery.');
  }
}

module.exports = { connect };
