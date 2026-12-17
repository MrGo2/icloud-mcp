const { simpleParser } = require('mailparser');

const HTML_MAX_BYTES = 1024 * 1024;
const HTML_SIZE_ERROR = 'HTML reads require a message up to 1 MiB including attachments. Use format "text" instead.';

function parseMessage(source, html) {
  if (!html) return simpleParser(source);
  if (Buffer.byteLength(source) > HTML_MAX_BYTES) throw new Error(HTML_SIZE_ERROR);
  // Keep cid: references instead of embedding attachment data in the body.
  return simpleParser(source, { keepCidLinks: true, skipHtmlToText: true, skipTextToHtml: true });
}

module.exports = { HTML_MAX_BYTES, HTML_SIZE_ERROR, parseMessage };
