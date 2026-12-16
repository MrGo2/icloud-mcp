/**
 * CardDAV client for iCloud Contacts
 */

const { DAVClient } = require('tsdav');
const { parseVCard, encodeVCardValue } = require('./vcard');
const config = require('../config');
const { getCredentials } = require('../auth');

const { readCardForWrite, updateCard } = require('./update-card');
const { resolveContactUrl } = require('./contact-url');

let cachedClient = null;

/**
 * Get or create CardDAV client
 */
async function getClient() {
  if (cachedClient) {
    return cachedClient;
  }

  const creds = getCredentials();

  const client = new DAVClient({
    serverUrl: config.CARDDAV.SERVER_URL,
    credentials: {
      username: creds.email,
      password: creds.password
    },
    authMethod: 'Basic',
    defaultAccountType: 'carddav'
  });

  try {
    await client.login();
    cachedClient = client;
    return client;
  } catch (error) {
    if (error.message?.includes('401') || error.message?.includes('auth')) {
      throw new Error('UNAUTHORIZED');
    }
    throw error;
  }
}

/**
 * Clear cached client
 */
function clearClient() {
  cachedClient = null;
}

/**
 * Get all address books
 */
async function getAddressBooks() {
  const client = await getClient();
  const addressBooks = await client.fetchAddressBooks();
  return addressBooks.map(ab => ({
    url: ab.url,
    displayName: ab.displayName || 'Contacts'
  }));
}

/**
 * Fetch every contact from every address book, sorted by display name
 */
async function fetchAllContacts() {
  const client = await getClient();
  const addressBooks = await client.fetchAddressBooks();

  const allContacts = [];

  for (const addressBook of addressBooks) {
    try {
      const vcards = await client.fetchVCards({ addressBook });

      for (const vcard of vcards) {
        const contact = parseVCard(vcard.data, vcard.url);
        if (contact && contact.displayName) {
          allContacts.push(contact);
        }
      }
    } catch (error) {
      console.error(`Error fetching from address book:`, error.message);
    }
  }

  // Sort by display name
  allContacts.sort((a, b) => a.displayName.localeCompare(b.displayName));

  return allContacts;
}

/**
 * List contacts
 */
async function listContacts(count = 25) {
  const allContacts = await fetchAllContacts();
  return allContacts.slice(0, count);
}

/**
 * Search contacts
 */
async function searchContacts(query, count = 25) {
  return (await contactPage(query, count, 0)).items;
}

async function contactPage(query, count, offset) {
  // Search the FULL contact list; capping before filtering missed anyone
  // past the first `count * 2` in alphabetical order (issue behind PR #4/#7)
  const allContacts = await fetchAllContacts();
  const lowerQuery = query?.toLowerCase();

  const matches = query === undefined ? allContacts : allContacts.filter(contact => {
    const searchText = [
      contact.displayName,
      contact.firstName,
      contact.lastName,
      contact.organization,
      ...contact.emails.map(e => e.value),
      ...contact.phones.map(p => p.value)
    ].join(' ').toLowerCase();

    return searchText.includes(lowerQuery);
  });

  return { items: matches.slice(offset, offset + count), total: matches.length };
}

/**
 * Get contact by URL
 */
async function getContact(contactUrl) {
  const client = await getClient();

  const { href, addressBook } = await resolveContactUrl(client, contactUrl);
  const vcard = await client.fetchVCards({
    addressBook,
    objectUrls: [href],
    fetchOptions: { redirect: 'error' }
  });

  if (vcard && vcard[0]) {
    return parseVCard(vcard[0].data, vcard[0].url);
  }

  throw new Error('Contact not found');
}

/**
 * Create a new contact
 */
async function createContact({ displayName, firstName, lastName, email, phone, organization, title, notes }) {
  const client = await getClient();
  const addressBooks = await client.fetchAddressBooks();

  if (addressBooks.length === 0) {
    throw new Error('No address book found');
  }

  const addressBook = addressBooks[0];
  const uid = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

  let vcard = `BEGIN:VCARD
VERSION:3.0
UID:${uid}
FN:${encodeVCardValue(displayName || `${firstName || ''} ${lastName || ''}`.trim())}
N:${encodeVCardValue(lastName || '')};${encodeVCardValue(firstName || '')};;;`;

  if (email) {
    vcard += `\nEMAIL;TYPE=INTERNET:${encodeVCardValue(email)}`;
  }
  if (phone) {
    vcard += `\nTEL;TYPE=CELL:${encodeVCardValue(phone)}`;
  }
  if (organization) {
    vcard += `\nORG:${encodeVCardValue(organization)}`;
  }
  if (title) {
    vcard += `\nTITLE:${encodeVCardValue(title)}`;
  }
  if (notes) {
    vcard += `\nNOTE:${encodeVCardValue(notes)}`;
  }

  vcard += `\nEND:VCARD`;

  const result = await client.createVCard({
    addressBook,
    filename: `${uid}.vcf`,
    vCardString: vcard
  });

  return {
    success: true,
    uid,
    url: result?.url
  };
}

/**
 * Delete a contact
 */
async function deleteContact(contactUrl) {
  const client = await getClient();

  const { href, etag, response } = await readCardForWrite(client, contactUrl);
  await response.body?.cancel();
  const result = await client.deleteVCard({
    vCard: { url: href, etag },
    fetchOptions: { redirect: 'error' }
  });
  if (result.status === 412) throw new Error('Contact changed on the server. Read it again before deleting.');
  if (!result.ok) throw new Error('CardDAV DELETE failed: ' + result.status);

  return { success: true };
}

module.exports = {
  contactPage,
  getClient,
  clearClient,
  getAddressBooks,
  listContacts,
  searchContacts,
  getContact,
  createContact,
  deleteContact,
  updateContact: async (url, edits) => updateCard(await getClient(), url, edits),
  parseVCard
};
