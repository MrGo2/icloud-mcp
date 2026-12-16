const { resolveContactUrl } = require('./contact-url');
const { mergeVCard } = require('./vcard');

// A multiget XML response can normalize line endings. GET the original bytes
// and use only the strong validator returned with that exact representation.
async function readCardForWrite(client, contactUrl) {
  const { href } = await resolveContactUrl(client, contactUrl);
  const response = await fetch(href, { method: 'GET', headers: client.authHeaders, redirect: 'error' });
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('CardDAV GET failed: ' + response.status);
  }
  const etag = response.headers.get('etag');
  if (!/^"[^"\s]+"$/.test(etag)) {
    await response.body?.cancel();
    throw new Error('Missing strong CardDAV ETag. Operation cancelled.');
  }
  return { href, etag, response };
}

async function updateCard(client, contactUrl, edits) {
  const { href, etag, response } = await readCardForWrite(client, contactUrl);
  const original = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await response.arrayBuffer());
  const data = mergeVCard(original, edits);
  if (data !== original) {
    const result = await client.updateVCard({
      vCard: { url: href, data, etag },
      fetchOptions: { redirect: 'error' }
    });
    if (result.status === 412) throw new Error('Contact changed on the server. Read it again before editing.');
    if (!result.ok) throw new Error('CardDAV PUT failed: ' + result.status);
  }
  return { success: true, message: 'Contact updated successfully' };
}

module.exports = { readCardForWrite, updateCard };
