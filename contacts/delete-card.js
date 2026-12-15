const { readCardForWrite } = require('./update-card');

// Read the card for a strong ETag so DELETE sends If-Match, then check the
// response because tsdav returns 4xx/5xx responses without throwing.
async function deleteCard(client, contactUrl) {
  const { url, etag } = await readCardForWrite(client, contactUrl);
  const result = await client.deleteVCard({
    vCard: { url: url.href, etag },
    fetchOptions: { redirect: 'error' }
  });
  if (result?.status === 412) {
    throw new Error('Contact changed on the server. Read it again before deleting.');
  }
  if (!result?.ok) throw new Error('CardDAV DELETE failed: ' + (result?.status ?? 'unknown'));
  return { success: true };
}

module.exports = { deleteCard };
