// Only use direct children of an address book discovered for this account.
async function resolveContactUrl(client, contactUrl) {
  const invalid = () => new Error('Expected a contact URL in a discovered address book');
  if (typeof contactUrl !== 'string' || !URL.canParse(contactUrl) ||
      /[?#\\]|%2f|%5c/i.test(contactUrl)) throw invalid();
  const url = new URL(contactUrl);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname.endsWith('/')) {
    throw invalid();
  }

  const parent = new URL('.', url).href;
  const books = await client.fetchAddressBooks();
  const book = books.find(({ url }) => new URL(url.replace(/\/?$/, '/')).href === parent);
  if (!book) throw invalid();
  return { href: url.href, addressBook: { ...book, url: parent } };
}

module.exports = { resolveContactUrl };
