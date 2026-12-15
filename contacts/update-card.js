const { mergeVCard } = require('./vcard');

// A multiget XML response can normalize line endings. GET the original bytes
// and use only the strong validator returned with that exact representation.
async function readCardForWrite(client, contactUrl) {
  const url = new URL(contactUrl);
  const parent = new URL('.', url).href;
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname.endsWith('/') || /%2f|%5c/i.test(url.pathname) ||
      !(await client.fetchAddressBooks()).some(book => new URL(book.url.replace(/\/?$/, '/')).href === parent)) {
    throw new Error('Expected a contact URL in a discovered address book');
  }
  const response = await fetch(url.href, { method: 'GET', headers: client.authHeaders, redirect: 'error' });
  if (response.status !== 200) throw new Error('CardDAV GET failed: ' + response.status);
  const etag = response.headers.get('etag');
  if (!/^"[^"\s]+"$/.test(etag)) throw new Error('Missing strong CardDAV ETag. Update cancelled.');
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
  return { url, etag, data: original };
}

async function updateCard(client, contactUrl, edits) {
  const { url, etag, data: original } = await readCardForWrite(client, contactUrl);
  const data = mergeVCard(original, edits);
  if (data !== original) {
    const result = await client.updateVCard({
      vCard: { url: url.href, data, etag },
      fetchOptions: { redirect: 'error' }
    });
    if (result.status === 412) throw new Error('Contact changed on the server. Read it again before editing.');
    if (!result.ok) throw new Error('CardDAV PUT failed: ' + result.status);
  }
  return { success: true, message: 'Contact updated successfully' };
}

module.exports = { readCardForWrite, updateCard };
