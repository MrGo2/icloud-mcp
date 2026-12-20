/**
 * Contacts module for iCloud MCP
 * Provides contacts tools via CardDAV (cloud) or the Contacts framework (local)
 */

const { offsetInput, pageOutput, pageResult, pageText } = require('../utils/paging');
const { z } = require('zod');
const cloudClient = require('./carddav-client');
const localClient = require('./local-client');
const { formatSuccess, formatError, withErrorHandler } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { isLocalMode } = require('../mode');
const config = require('../config');
const { birthdayRange, birthdayInput, creationInput } = require('./contact-fields');
const { photoResult } = require('./photo');

/**
 * Get the appropriate client based on current mode
 */
function getClient() {
  return isLocalMode() ? localClient : cloudClient;
}

/**
 * Normalize contact from local format to common format
 */
function normalizeLocalContact(contact) {
  function entries(values, first) {
    const all = values?.length ? values : (first ? [first] : []);
    return all.map(item => typeof item === 'string' ? { value: item } : item);
  }
  return {
    displayName: contact.name || `${contact.firstName || ''} ${contact.lastName || ''}`.trim(),
    firstName: contact.firstName,
    lastName: contact.lastName,
    ...(contact.birthday && { birthday: contact.birthday }),
    emails: entries(contact.emails, contact.email),
    phones: entries(contact.phones, contact.phone),
    organization: contact.organization,
    title: contact.jobTitle,
    notes: contact.note,
    url: contact.id, // Use ID as URL for local contacts
    uid: contact.id
  };
}

/**
 * Normalize contact list based on mode
 */
function normalizeContacts(contacts, isLocal) {
  if (!isLocal) return contacts;
  return contacts.map(normalizeLocalContact);
}

function contactLines(contacts, local) {
  const formatEntry = entry => local && entry.type ? entry.value + ' (' + entry.type + ')' : entry.value;
  return contacts.map((contact, i) => {
    let line = `${i + 1}. ${contact.displayName}`;

    if (contact.emails && contact.emails.length > 0) {
      line += `\n   Email: ${contact.emails.map(formatEntry).join(', ')}`;
    }
    if (contact.phones && contact.phones.length > 0) {
      line += `\n   Phone: ${contact.phones.map(formatEntry).join(', ')}`;
    }
    if (contact.organization) {
      line += `\n   Company: ${contact.organization}`;
    }
    if (contact.birthday) line += '\n   Birthday: ' + contact.birthday;
    line += `\n   ${local ? 'ID' : 'URL'}: ${contact.url}`;

    return line;
  });
}

/**
 * Handler: List contacts
 */
async function handleListContacts(args) {
  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);
  const local = isLocalMode();
  const client = getClient();

  const range = birthdayRange(args);
  const page = args.offset === undefined && !range
    ? null : await client.contactPage(undefined, count, args.offset ?? 0, range);
  const rawContacts = page ? page.items : await client.listContacts(count);
  const contacts = normalizeContacts(rawContacts, local);
  const result = pageResult(contacts, args.offset ?? 0, page);
  const suffix = pageText(result);

  if (contacts.length === 0) {
    return formatSuccess('No contacts found.' + suffix, result);
  }

  const lines = contactLines(contacts, local);
  return formatSuccess(`Contacts (${contacts.length}):\n\n${lines.join('\n\n')}` + suffix, result);
}

/**
 * Handler: Search contacts
 */
async function handleSearchContacts(args) {
  if (!args.query) {
    return formatError(new Error('Search query is required'));
  }

  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);
  const local = isLocalMode();
  const client = getClient();

  const page = args.offset === undefined ? null : await client.contactPage(args.query, count, args.offset);
  const rawContacts = page ? page.items : await client.searchContacts(args.query, count);
  const contacts = normalizeContacts(rawContacts, local);
  const result = pageResult(contacts, args.offset, page);
  const suffix = pageText(result);

  if (contacts.length === 0) {
    return formatSuccess(`No contacts found matching "${args.query}".` + suffix, result);
  }

  const lines = contactLines(contacts, local);
  return formatSuccess(`Search results for "${args.query}" (${contacts.length}):\n\n${lines.join('\n\n')}` + suffix, result);
}

/**
 * Handler: Read contact
 */
async function handleReadContact(args) {
  if (!args.contactUrl) {
    return formatError(new Error('Contact URL/ID is required'));
  }

  const local = isLocalMode();
  const client = getClient();

  // Local uses readContact, cloud uses getContact
  const rawContact = local
    ? await client.readContact(args.contactUrl)
    : await client.getContact(args.contactUrl);

  const contact = local ? normalizeLocalContact(rawContact) : rawContact;

  const emailList = contact.emails && contact.emails.length > 0
    ? contact.emails.map(e => `  - ${e.value} (${e.label || e.type || 'other'})`).join('\n')
    : '  (none)';

  const phoneList = contact.phones && contact.phones.length > 0
    ? contact.phones.map(p => `  - ${p.value} (${p.label || p.type || 'other'})`).join('\n')
    : '  (none)';

  let extraDetails = '';
  if (local) {
    const addresses = rawContact.addresses.map(address =>
      `  - ${[address.street, address.city, address.state, address.zip, address.country].filter(Boolean).join(', ')} (${address.label})`
    ).join('\n');
    extraDetails = `\nDepartment: ${rawContact.department || '(not set)'}\nBirthday: ${rawContact.birthday || '(not set)'}\n\nAddresses:\n${addresses || '  (none)'}\n`;
    for (const key of ['prefix', 'middleName', 'suffix', 'nickname', 'dates', 'urls', 'relatedNames']) {
      if (rawContact[key]?.length) extraDetails += key + ': ' + JSON.stringify(rawContact[key]) + '\n';
    }
  } else {
    extraDetails = Object.entries(contact)
      .filter(([key, value]) => !['url', 'uid', 'displayName', 'firstName', 'lastName', 'organization', 'title', 'notes'].includes(key)
        && value?.length)
      .map(([key, value]) => key + ': ' + JSON.stringify(value)).join('\n');
  }

  return formatSuccess(
    `Contact Details:

Name: ${contact.displayName}
First Name: ${contact.firstName || '(not set)'}
Last Name: ${contact.lastName || '(not set)'}

Emails:
${emailList}

Phones:
${phoneList}

Organization: ${contact.organization || '(not set)'}
Title: ${contact.title || '(not set)'}
${extraDetails}
Notes: ${contact.notes || '(none)'}

${local ? 'ID' : 'URL'}: ${contact.url}
UID: ${contact.uid}`
  );
}

/**
 * Handler: Create contact
 */
async function handleCreateContact(args) {
  if (!args.displayName && !args.firstName && !args.lastName) {
    return formatError(new Error('At least displayName or firstName/lastName is required'));
  }

  const local = isLocalMode();
  const client = getClient();

  const result = await client.createContact({
    ...Object.fromEntries(Object.keys(creationInput).filter(key => args[key] !== undefined).map(key => [key, args[key]])),
    displayName: args.displayName,
    firstName: args.firstName,
    lastName: args.lastName,
    email: args.email,
    phone: args.phone,
    organization: args.organization,
    jobTitle: args.title, // Local uses jobTitle
    title: args.title,    // Cloud uses title
    note: args.notes,     // Local uses note
    notes: args.notes,    // Cloud uses notes
    ...(local && args.accountId !== undefined ? { accountId: args.accountId } : {})
  });

  const name = args.displayName || `${args.firstName || ''} ${args.lastName || ''}`.trim();

  return formatSuccess(
    `Contact created successfully!\n\nName: ${name}${args.email ? `\nEmail: ${args.email}` : ''}${args.phone ? `\nPhone: ${args.phone}` : ''}${args.organization ? `\nOrganization: ${args.organization}` : ''}\n${local ? 'ID' : 'UID'}: ${result.uid || result.id}`
  );
}

/**
 * Handler: Update contact
 */
async function handleUpdateContact(args) {
  const { contactUrl, ...edits } = args;
  if (!isLocalMode()) {
    const result = await cloudClient.updateContact(contactUrl, edits);
    return formatSuccess(result.message);
  }
  const { title, notes, ...updates } = edits;
  const result = await localClient.updateContact(contactUrl, { ...updates, jobTitle: title, note: notes });
  return formatSuccess(result.message);
}

/**
 * Handler: Delete contact
 */
async function handleDeleteContact(args) {
  if (!args.contactUrl) {
    return formatError(new Error('Contact URL/ID is required'));
  }

  const client = getClient();
  await client.deleteContact(args.contactUrl);

  return formatSuccess('Contact deleted successfully.');
}

/**
 * Handler: List contact accounts (LOCAL mode only)
 */
async function handleListContactAccounts(args) {
  if (!isLocalMode()) {
    return formatError(new Error('list-contact-accounts is only available in LOCAL mode'));
  }

  const accounts = await localClient.listAccounts();

  if (accounts.length === 0) {
    return formatSuccess('No contact accounts found.', listResult([]));
  }

  const lines = accounts.map((account, i) => {
    return `${i + 1}. ${account.name}\n   Groups: ${account.groupCount}\n   ID: ${account.id}`;
  });

  return formatSuccess(`Contact Accounts (${accounts.length}):\n\n${lines.join('\n\n')}`, listResult(accounts));
}

/**
 * Handler: List contact groups (LOCAL mode only)
 */
async function handleListContactGroups(args) {
  if (!isLocalMode()) {
    return formatError(new Error('list-contact-groups is only available in LOCAL mode'));
  }

  const groups = await localClient.listGroups(args.accountId || null);

  if (groups.length === 0) {
    return formatSuccess('No contact groups found.', listResult([]));
  }

  const lines = groups.map((group, i) => {
    return `${i + 1}. ${group.name}\n   Account: ${group.accountName}\n   Contacts: ${group.contactCount}\n   ID: ${group.id}`;
  });

  return formatSuccess(`Contact Groups (${groups.length}):\n\n${lines.join('\n\n')}`, listResult(groups));
}

// Tool definitions
const contactsTools = [
  {
    name: 'list-contacts',
    outputSchema: pageOutput('Contacts'),
    title: 'List Contacts',
    description: 'Lists contacts from the user\'s address book, up to 50 per call, including the handle for read-contact, delete-contact and update-contact. For a targeted lookup, search-contacts filters by name, email or phone, and by organization in LOCAL mode.',
    inputSchema: {
      ...birthdayInput,
      offset: offsetInput,
      count: z.number().int().min(1).max(50).optional().describe('Number of contacts to retrieve (default: 25, max: 50)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleListContacts, 'list-contacts')
  },
  {
    name: 'search-contacts',
    outputSchema: pageOutput('Matching contacts'),
    title: 'Search Contacts',
    description: 'Find matching contacts by name, email or phone. macOS Contacts (LOCAL) also searches organizations. Use list-contacts to browse without a query. Start with offset 0 for pagination and pass a matching ID or URL to read-contact for full details.',
    inputSchema: {
      query: z.string().describe('Search query (name, email, phone, or LOCAL organization)'),
      offset: offsetInput,
      count: z.number().int().min(1).max(50).optional().describe('Max results (default: 25, max: 50)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleSearchContacts, 'search-contacts')
  },
  {
    name: 'read-contact',
    title: 'Read Contact',
    description: 'Read one contact from macOS Contacts or iCloud CardDAV. Use the full ID or URL from list-contacts or search-contacts as contactUrl. Use get-photo separately for the image.',
    inputSchema: {
      contactUrl: z.string().describe('URL or ID of the contact (from list-contacts output)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleReadContact, 'read-contact')
  },
  {
    name: 'get-photo',
    title: 'Get Contact Photo',
    description: 'Get a contact photo as a JPEG, PNG, GIF or WebP image up to 10 MiB. External image URLs are never fetched.',
    inputSchema: { contactUrl: z.string().min(1).describe('Complete contact ID or URL from list-contacts or search-contacts') },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: withErrorHandler(async ({ contactUrl }) => photoResult(await getClient().getPhoto(contactUrl)), 'get-photo')
  },
  {
    name: 'create-contact',
    title: 'Create Contact',
    description: 'Creates a contact in the user\'s address book (the Contacts framework in LOCAL mode, iCloud over CardDAV in cloud mode). Every field is optional, so pass at least a name (displayName, or firstName and lastName) along with any known email, phone, organization, job title or notes.',
    inputSchema: {
      ...creationInput,
      displayName: z.string().optional().describe('Full display name'),
      firstName: z.string().optional().describe('First name'),
      lastName: z.string().optional().describe('Last name'),
      email: z.string().optional().describe('Email address'),
      phone: z.string().optional().describe('Phone number'),
      organization: z.string().optional().describe('Company/Organization'),
      title: z.string().optional().describe('Job title'),
      notes: z.string().optional().describe('Notes about the contact'),
      accountId: z.string().optional().describe('LOCAL only: ID from list-contact-accounts (defaults to the macOS default account)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":false},
    handler: withErrorHandler(handleCreateContact, 'create-contact')
  },
  {
    name: 'update-contact',
    title: 'Update Contact',
    description: 'Updates an existing contact. Experimental in CLOUD with a strong ETag. CLOUD edits to structured names preserve the formatted display name (FN). Omitted fields stay as they are, and an empty string clears a name, organization, title or notes. Email and phone values are appended unless a replacement selector is supplied.',
    inputSchema: {
      contactUrl: z.string().describe('CLOUD contact URL or complete LOCAL contact ID from list-contacts or search-contacts'),
      firstName: z.string().optional().describe('First name'),
      lastName: z.string().optional().describe('Last name'),
      organization: z.string().optional().describe('Company/Organization'),
      title: z.string().optional().describe('Job title'),
      notes: z.string().optional().describe('Notes about the contact (LOCAL requires the Contacts notes entitlement)'),
      email: z.string().optional().describe('Email address to add or use as a replacement'),
      phone: z.string().optional().describe('Phone number to add or use as a replacement'),
      replaceEmail: z.string().optional().describe('Exact existing email address to replace (requires email)'),
      replacePhone: z.string().optional().describe('Exact existing phone number to replace (requires phone)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleUpdateContact, 'update-contact')
  },
  {
    name: 'delete-contact',
    title: 'Delete Contact',
    description: 'Permanently deletes a contact from the user\'s address book. Takes the handle returned by list-contacts or search-contacts; there is no undo through this server.',
    inputSchema: {
      contactUrl: z.string().describe('URL or ID of the contact to delete (from list-contacts output)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleDeleteContact, 'delete-contact')
  },
  {
    name: 'list-contact-accounts',
    outputSchema: listOutput('Contact accounts'),
    title: 'List Contact Accounts',
    description: 'Lists all contact accounts (iCloud, Google, Exchange, etc.) - LOCAL mode only',
    inputSchema: {},
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleListContactAccounts, 'list-contact-accounts')
  },
  {
    name: 'list-contact-groups',
    outputSchema: listOutput('Contact groups'),
    title: 'List Contact Groups',
    description: 'Lists contact groups from all accounts or a specific account - LOCAL mode only',
    inputSchema: {
      accountId: z.string().optional().describe('Optional account ID to filter groups by (from list-contact-accounts)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(handleListContactGroups, 'list-contact-groups')
  }
];

module.exports = {
  contactsTools,
  handleListContacts,
  handleSearchContacts,
  handleReadContact,
  handleCreateContact,
  handleUpdateContact,
  handleDeleteContact,
  handleListContactAccounts,
  handleListContactGroups
};
