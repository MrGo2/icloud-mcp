// Read-only access to the default Photos library: its Core Data store, its search
// index and the preview JPEGs Photos keeps on this Mac. Originals are never opened, so
// nothing is downloaded from iCloud.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync } = require('node:child_process');

// The OS is stable for the lifetime of this process. A library can change between calls.
let hostVerified = false;
// Core Data stores dates as seconds since 2001-01-01 UTC.
const EPOCH_2001 = 978307200;
const VISIBLE = 'a.ZTRASHEDSTATE = 0 AND a.ZHIDDEN = 0 AND a.ZVISIBILITYSTATE = 0 AND a.ZKIND IN (0, 1)';
const USER_ALBUM = 'g.ZKIND = 2 AND g.ZTRASHEDSTATE = 0';
const MAX_BYTES = 1024 * 1024;
// Lexicon categories with text on macOS 27.2, plus those osxphotos maps. Unknown categories and the
// ID document type, card type and name (4130, 11000, 11010) are never searched.
const SEARCHED = [1010, 1020, 1030, 1040, 1050, 1060, 1070, 2010, 2020, 2030, 2050, 2060, 2070, 2080, 2090, 2100,
  2110, 2120, 2130, 2140, 2150, 2160, 2170, 2180, 2190, 2210, 2220, 2230, 2240, 2250, 2260, 3000, 3001, 3010, 3020, 3030,
  4000, 4010, 4020, 4050, 4060, 4080, 4090, 4100, 4110, 4120, 5000, 5010, 5020, 5030, 5050, 5060, 5070, 5080, 5090,
  5100, 5110, 5120, 5130, 5140, 5150, 5180, 5190, 5200, 6000, 6060, 7000, 7010, 7020, 7030, 8000, 8020, 8030, 8040,
  8050, 8051, 8060, 8070, 8080, 8160, 8170].join(', ');

// Fixed texts: raw errors can carry library paths and command arguments.
const MESSAGES = {
  MACOS: 'Photos requires macOS 27 on the Mac running the server.',
  NO_LIBRARY: 'No Photos library at ~/Pictures/Photos Library.photoslibrary.',
  DENIED: 'The Photos library is not readable. Grant Full Disk Access to the server host in System Settings > Privacy & Security.',
  VERSION: 'This Photos library version is not supported. Use a compatible macOS 27 Photos library.',
  BUSY: 'The Photos library is busy. Retry shortly.',
  RANGE: 'start must be earlier than end.',
  ALBUM: 'Album not found. Use list-photo-albums for a current id.',
  NOT_FOUND: 'Photo not found. Use search-photos for a current id.',
  VIDEO: 'Only photos can be viewed. Videos are not returned.',
  NO_PREVIEW: 'This photo has no local preview. Nothing was downloaded.',
  INVALID: 'The local preview is not a supported JPEG.',
  TOO_LARGE: 'The image exceeds 1 MiB. Retry with a smaller maxDimension.',
  TIMEOUT: 'Resizing the preview timed out.',
  CANCELLED: 'Photos request cancelled.',
  FAILED: 'The Photos request failed.'
};

class PhotosError extends Error {
  constructor(code) {
    super(MESSAGES[code]);
    this.code = code;
  }
}

// Lower then upper case maps every sigma to Σ and both ß and ẞ to SS.
const fold = text => text.toLowerCase().toUpperCase().normalize('NFC');
const words = text => fold(text).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? [];
const libraryRoot = () => path.join(os.homedir(), 'Pictures', 'Photos Library.photoslibrary');
// Nearest millisecond whose search bound is not after the stored time.
const dateMs = created => { const ms = Math.round(created * 1000); return ms / 1000 > created ? ms - 1 : ms; };

function verifyHost() {
  if (hostVerified) return;
  if (process.platform !== 'darwin') throw new PhotosError('MACOS');
  let version;
  try {
    version = execFileSync('/usr/bin/sw_vers', ['-productVersion'], {
      encoding: 'utf8', env: { PATH: '/usr/bin:/bin' }, timeout: 2000, stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    throw new PhotosError('MACOS');
  }
  if (!/^27(?:\.\d+)*$/.test(version.trim())) throw new PhotosError('MACOS');
  hostVerified = true;
}

function verifyLayout(db) {
  // macOS 15, 26 and 27 all report 5001. Resolve every required column in
  // this snapshot without reading rows, including for direct previews.
  db.prepare(`SELECT a.Z_PK, a.ZUUID, a.ZDATECREATED, a.ZWIDTH, a.ZHEIGHT, a.ZFAVORITE, ${VISIBLE},
      g.Z_PK, g.ZUUID, g.ZTITLE, ${USER_ALBUM}, j.Z_34ALBUMS, j.Z_3ASSETS,
      attr.Z_PK, attr.ZASSET, attr.ZTITLE, attr.ZORIGINALFILENAME, attr.ZASSETDESCRIPTION,
      d.Z_PK, d.ZLONGDESCRIPTION, k.Z_1ASSETATTRIBUTES, k.Z_53KEYWORDS, w.Z_PK, w.ZTITLE
    FROM ZASSET a, ZGENERICALBUM g, Z_34ASSETS j, ZADDITIONALASSETATTRIBUTES attr,
      ZASSETDESCRIPTION d, Z_1KEYWORDS k, ZKEYWORD w LIMIT 0`).get();
}

function withLibrary(read) {
  verifyHost();
  const root = libraryRoot();
  let plist;
  try {
    plist = fs.readFileSync(path.join(root, 'database', 'DataModelVersion.plist'), 'utf8');
  } catch (error) {
    throw new PhotosError(error.code === 'ENOENT' ? 'NO_LIBRARY' : 'DENIED');
  }
  const version = /<key>LibrarySchemaVersion<\/key>\s*<integer>(\d+)<\/integer>/.exec(plist)?.[1];
  if (version !== '5001') throw new PhotosError('VERSION');
  const { DatabaseSync } = require('node:sqlite');
  let db;
  try {
    db = new DatabaseSync(path.join(root, 'database', 'Photos.sqlite'), { readOnly: true, timeout: 1000 });
  } catch {
    throw new PhotosError('FAILED');
  }
  try {
    // SQLite's LIKE folds ASCII only.
    db.function('photos_contains', (text, needle) => typeof text === 'string' && fold(text).includes(needle) ? 1 : 0);
    // One snapshot for every statement, so a count and its page agree while Photos writes.
    db.exec('BEGIN');
    verifyLayout(db);
    return read(db);
  } catch (error) {
    if (error instanceof PhotosError) throw error;
    const code = error.errcode & 0xff;
    throw new PhotosError(code === 5 || code === 6 ? 'BUSY' : code === 1 ? 'VERSION' : 'FAILED');
  } finally {
    db.close();
  }
}

function listAlbums(limit, offset) {
  return withLibrary(db => ({
    total: db.prepare(`SELECT count(*) n FROM ZGENERICALBUM g WHERE ${USER_ALBUM}`).get().n,
    items: db.prepare(`SELECT g.ZUUID id, coalesce(g.ZTITLE, '') name,
        (SELECT count(*) FROM Z_34ASSETS j JOIN ZASSET a ON a.Z_PK = j.Z_3ASSETS
          WHERE j.Z_34ALBUMS = g.Z_PK AND ${VISIBLE}) itemCount
      FROM ZGENERICALBUM g WHERE ${USER_ALBUM} ORDER BY g.ZTITLE, g.ZUUID LIMIT ? OFFSET ?`)
      .all(limit, offset).map(row => ({ ...row }))
  }));
}

// Ids of the photos whose entries in Photos' search index hold every word of the query. Each
// lexeme_ids blob lists lexicon.lexeme_id values as strictly ascending little-endian 32-bit integers.
// A missing, unbuilt or unrecognised index adds no matches, leaving titles, captions and keywords.
function indexed(db, query) {
  const wanted = new Set(words(query));
  if (!wanted.size) return [];
  try {
    db.prepare('ATTACH ? AS leo').run(path.join(libraryRoot(), 'database', 'search', 'leo.sqlite'));
    // Like verifyLayout: resolve every index column read below without reading rows.
    db.prepare(`SELECT i.identifier, i.type, i.lexeme_ids, l.lexeme_id, l.category, l.content
      FROM leo.items i, leo.lexicon l LIMIT 0`).get();
  } catch (error) {
    const code = error.errcode & 0xff;
    if (code === 5 || code === 6) throw error;
    return [];
  }
  const lexemes = new Map();
  for (const { id, content } of db.prepare(
    `SELECT lexeme_id id, content FROM leo.lexicon WHERE category IN (${SEARCHED})`).iterate()) {
    if (typeof content !== 'string') continue;
    for (const word of words(content)) {
      if (wanted.has(word)) lexemes.set(id, (lexemes.get(id) ?? new Set()).add(word));
    }
  }
  const ids = [];
  for (const { identifier, blob } of db.prepare('SELECT identifier, lexeme_ids blob FROM leo.items WHERE type = 1').iterate()) {
    if (!(blob instanceof Uint8Array) || blob.length % 4) return [];
    const view = new DataView(blob.buffer, blob.byteOffset, blob.length);
    const found = new Set();
    for (let at = 0, last = -1; at < blob.length; at += 4) {
      const id = view.getUint32(at, true);
      if (id <= last) return [];
      last = id;
      for (const word of lexemes.get(id) ?? []) found.add(word);
    }
    if (found.size === wanted.size) ids.push(identifier);
  }
  return ids;
}

function searchPhotos({ start, end, albumId, favoritesOnly, mediaType, query, limit, offset }) {
  if (start !== undefined && end !== undefined && start >= end) throw new PhotosError('RANGE');
  return withLibrary(db => {
    const where = [VISIBLE];
    const params = [];
    if (start !== undefined) {
      where.push('a.ZDATECREATED >= ?');
      params.push((start - EPOCH_2001 * 1000) / 1000);
    }
    if (end !== undefined) {
      where.push('a.ZDATECREATED < ?');
      params.push((end - EPOCH_2001 * 1000) / 1000);
    }
    if (favoritesOnly) where.push('a.ZFAVORITE = 1');
    if (mediaType) {
      where.push('a.ZKIND = ?');
      params.push(mediaType === 'video' ? 1 : 0);
    }
    if (albumId !== undefined) {
      const album = db.prepare(`SELECT g.Z_PK pk FROM ZGENERICALBUM g WHERE g.ZUUID = ? AND ${USER_ALBUM}`).get(albumId);
      if (!album) throw new PhotosError('ALBUM');
      where.push('EXISTS (SELECT 1 FROM Z_34ASSETS j WHERE j.Z_3ASSETS = a.Z_PK AND j.Z_34ALBUMS = ?)');
      params.push(album.pk);
    }
    if (query !== undefined) {
      // The keyword subquery is uncorrelated, so SQLite runs it once per statement, not once per photo.
      where.push(`(photos_contains(attr.ZTITLE, ?)
        OR EXISTS (SELECT 1 FROM ZASSETDESCRIPTION d WHERE d.Z_PK = attr.ZASSETDESCRIPTION AND photos_contains(d.ZLONGDESCRIPTION, ?))
        OR attr.Z_PK IN (SELECT k.Z_1ASSETATTRIBUTES FROM Z_1KEYWORDS k
          WHERE k.Z_53KEYWORDS IN (SELECT w.Z_PK FROM ZKEYWORD w WHERE photos_contains(w.ZTITLE, ?)))
        OR a.ZUUID IN (SELECT value FROM json_each(?)))`);
      const needle = fold(query);
      params.push(needle, needle, needle, JSON.stringify(indexed(db, query)));
    }
    const from = `FROM ZASSET a LEFT JOIN ZADDITIONALASSETATTRIBUTES attr ON attr.ZASSET = a.Z_PK WHERE ${where.join(' AND ')}`;
    const total = db.prepare(`SELECT count(*) n ${from}`).get(...params).n;
    const rows = db.prepare(`SELECT a.Z_PK pk, a.ZUUID id, a.ZDATECREATED created, a.ZKIND kind, a.ZWIDTH width,
        a.ZHEIGHT height, a.ZFAVORITE favorite, attr.ZORIGINALFILENAME filename
      ${from} ORDER BY a.ZDATECREATED DESC, a.Z_PK DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const albums = new Map(rows.map(row => [row.pk, []]));
    if (rows.length) {
      const links = db.prepare(`SELECT j.Z_3ASSETS pk, coalesce(g.ZTITLE, '') name FROM Z_34ASSETS j
        JOIN ZGENERICALBUM g ON g.Z_PK = j.Z_34ALBUMS
        WHERE ${USER_ALBUM} AND j.Z_3ASSETS IN (${rows.map(() => '?').join(', ')}) ORDER BY g.ZTITLE, g.ZUUID`);
      for (const link of links.all(...rows.map(row => row.pk))) albums.get(link.pk).push(link.name);
    }
    const items = rows.map(row => ({
      id: row.id,
      // toJSON is toISOString, but null instead of a RangeError for a time outside Date's range.
      date: row.created === null ? null : new Date(dateMs(row.created) + EPOCH_2001 * 1000).toJSON(),
      filename: row.filename,
      mediaType: row.kind === 1 ? 'video' : 'photo',
      width: row.width,
      height: row.height,
      favorite: row.favorite === 1,
      albums: albums.get(row.pk)
    }));
    return { items, total };
  });
}

// Keep the decoding segments, the JFIF header and the ICC profile. Exif, XMP
// and IPTC can hold GPS coordinates, and images appended after EOI are dropped.
function stripJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new PhotosError('INVALID');
  const kept = [bytes.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let i = 2;
  // Fill bytes and markers without a length (TEM, RSTn, SOI, EOI) are refused.
  const segmentEnd = at => {
    const marker = bytes[at + 1];
    if (at + 4 > bytes.length || bytes[at] !== 0xff || marker < 0xc0 || marker === 0xff ||
        (marker >= 0xd0 && marker <= 0xd9)) throw new PhotosError('INVALID');
    const end = at + 2 + bytes.readUInt16BE(at + 2);
    if (end > bytes.length) throw new PhotosError('INVALID');
    return end;
  };
  for (;;) {
    const marker = bytes[i + 1];
    if (marker === 0xda) break;
    const end = segmentEnd(i);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      height = bytes.readUInt16BE(i + 5);
      width = bytes.readUInt16BE(i + 7);
    }
    const app = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    // A JFXX extension in APP0 can carry an embedded thumbnail with its own Exif.
    const jfif = marker === 0xe0 && bytes.toString('latin1', i + 4, i + 9) === 'JFIF\0';
    const icc = marker === 0xe2 && bytes.toString('latin1', i + 4, i + 16) === 'ICC_PROFILE\0';
    if (!app || jfif || icc) kept.push(bytes.subarray(i, end));
    i = end;
  }
  if (!width || !height) throw new PhotosError('INVALID');
  // Entropy-coded data escapes 0xFF as FF 00 and uses FF D0-D7 for restarts.
  // Before EOI, APPn and COM are refused; other markers start a segment that is skipped.
  const scan = i;
  for (let j = segmentEnd(i); j + 1 < bytes.length; j++) {
    if (bytes[j] !== 0xff) continue;
    const next = bytes[j + 1];
    if (next === 0x00 || next === 0xff || (next >= 0xd0 && next <= 0xd7)) continue;
    if (next === 0xd9) return { bytes: Buffer.concat([...kept, bytes.subarray(scan, j + 2)]), width, height };
    if ((next >= 0xe0 && next <= 0xef) || next === 0xfe) throw new PhotosError('INVALID');
    j = segmentEnd(j) - 1;
  }
  throw new PhotosError('INVALID');
}

async function resize(bytes, maxDimension, signal) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'icloud-mcp-photo-'));
  try {
    const input = path.join(dir, 'in.jpeg');
    const output = path.join(dir, 'out.jpeg');
    await fs.promises.writeFile(input, bytes, { mode: 0o600 });
    await new Promise((resolve, reject) => {
      execFile('/usr/bin/sips', ['-Z', String(maxDimension), input, '--out', output],
        { signal, timeout: 10000, killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin' } }, error => {
          if (!error) resolve();
          else reject(error.killed && !signal?.aborted ? new PhotosError('TIMEOUT') : error);
        });
    });
    return await fs.promises.readFile(output);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

const visibleKind = id =>
  withLibrary(db => db.prepare(`SELECT a.ZKIND kind FROM ZASSET a WHERE a.ZUUID = ? AND ${VISIBLE}`).get(id)?.kind);

async function viewPhoto(id, maxDimension, signal) {
  const kind = visibleKind(id);
  if (kind === undefined) throw new PhotosError('NOT_FOUND');
  if (kind !== 0) throw new PhotosError('VIDEO');
  const derivatives = path.join(libraryRoot(), 'resources', 'derivatives');
  let source;
  for (const file of [
    path.join(derivatives, id[0], id + '_1_105_c.jpeg'),
    path.join(derivatives, 'masters', id[0], id + '_4_5005_c.jpeg')
  ]) {
    try {
      source = await fs.promises.readFile(file, { signal });
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!source) throw new PhotosError('NO_PREVIEW');
  let image = stripJpeg(source);
  if (Math.max(image.width, image.height) > maxDimension) {
    image = stripJpeg(await resize(image.bytes, maxDimension, signal));
  }
  if (image.bytes.length > MAX_BYTES) throw new PhotosError('TOO_LARGE');
  return image.bytes;
}

module.exports = { PhotosError, listAlbums, searchPhotos, viewPhoto, stripJpeg };
