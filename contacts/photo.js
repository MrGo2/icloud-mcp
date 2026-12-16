const maxPhotoBytes = 10 * 1024 * 1024;

function photoResult(encoded) {
  if (!encoded) return { content: [{ type: 'text', text: 'This contact has no photo.' }] };
  const data = encoded.replace(/\s/g, '');
  if (Buffer.byteLength(data, 'base64') > maxPhotoBytes) throw new Error('Contact photo exceeds 10 MiB.');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.toString('base64').replace(/=+$/, '') !== data.replace(/={1,2}$/, '')) {
    throw new Error('Invalid contact photo data.');
  }
  let mimeType;
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') mimeType = 'image/jpeg';
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') mimeType = 'image/png';
  if (/^GIF8[79]a$/.test(bytes.toString('latin1', 0, 6))) mimeType = 'image/gif';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') mimeType = 'image/webp';
  if (!mimeType) throw new Error('Unsupported contact photo. Expected JPEG, PNG, GIF or WebP.');
  return { content: [{ type: 'image', data: bytes.toString('base64'), mimeType }] };
}

module.exports = { photoResult, maxPhotoBytes };
