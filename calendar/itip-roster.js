'use strict';

// Separate mail-managed participants from CalDAV scheduling. Apple can
// collapse distinct external mailboxes into the same principal.
const ownerKey = 'x-mcp-itip-organizer';
const guestKey = 'x-mcp-itip-attendee';

function managed(component) {
  return component.hasProperty(ownerKey) || component.hasProperty(guestKey);
}

function requireUnmanaged(component) {
  if (managed(component)) throw new Error('Remove email attendees with remove-attendees before changing this event.');
}

function roster(component) {
  const person = value => ({ address: 'mailto:' + value, name: null, role: null, response: null, rsvp: null });
  return {
    transport: 'email',
    organizer: person(component.getFirstPropertyValue(ownerKey)),
    attendees: component.getAllProperties(guestKey).map(p => person(p.getFirstValue()))
  };
}

module.exports = { ownerKey, guestKey, managed, requireUnmanaged, roster };
