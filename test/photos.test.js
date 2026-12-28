// Photos tools against a synthetic library in a temporary HOME. No real
// Photos data is read. Resizing uses the system sips on macOS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const { z } = require('zod');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-test-'));
process.env.HOME = process.env.TMPDIR = home;
process.env.TZ = 'America/Los_Angeles';
process.env.ICLOUD_PHOTOS_ENABLED = 'true';

const mode = require('../mode');
let sips;
// Exercise the same host versions on macOS runners of different generations.
function toolsOn(version) {
  const realRequire = Module.prototype.require;
  Module.prototype.require = function (id) {
    const loaded = realRequire.apply(this, arguments);
    if (id !== 'node:child_process') return loaded;
    return {
      ...loaded,
      execFile: (...args) => (sips ?? loaded.execFile)(...args),
      execFileSync(file, args) {
        assert.deepEqual([file, args], ['/usr/bin/sw_vers', ['-productVersion']]);
        return version + '\n';
      }
    };
  };
  try {
    delete require.cache[require.resolve('../photos/library')];
    delete require.cache[require.resolve('../photos')];
    return require('../photos').photosTools;
  } finally {
    Module.prototype.require = realRequire;
  }
}

const photosTools = toolsOn('27.2.1');
const { stripJpeg } = require('../photos/library');
mode.setMode('local');

const library = path.join(home, 'Pictures', 'Photos Library.photoslibrary');
const database = path.join(library, 'database');
const derivatives = path.join(library, 'resources', 'derivatives');
const plist = version => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n` +
  `\t<key>LibrarySchemaVersion</key>\n\t<integer>${version}</integer>\n</dict>\n</plist>\n`;
const id = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000';
const ALBUM = { meters: 'A0000001-0000-4000-8000-000000000000', bills: 'A0000002-0000-4000-8000-000000000000',
  trashed: 'A0000003-0000-4000-8000-000000000000', smart: 'A0000004-0000-4000-8000-000000000000' };

const u16 = n => Buffer.from([n >> 8, n & 0xff]);
const seg = (marker, payload) => Buffer.concat([Buffer.from([0xff, marker]), u16(payload.length + 2), payload]);
// Big-endian TIFF with a single GPSInfo pointer entry (no GPS IFD follows).
const GPS_EXIF = Buffer.concat([Buffer.from('Exif\0\0MM\0\x2a\0\0\0\x08\0\x01', 'latin1'),
  Buffer.from([0x88, 0x25, 0, 4, 0, 0, 0, 1, 0, 0, 0, 26, 0, 0, 0, 0])]);
const SOS = seg(0xda, Buffer.from([1, 1, 0, 0, 0x3f, 0]));
const kept = (width, height) => [
  Buffer.from([0xff, 0xd8]),
  seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
  seg(0xe2, Buffer.from('ICC_PROFILE\0\x01\x01icc', 'latin1')),
  seg(0xdb, Buffer.alloc(65, 1)),
  seg(0xc0, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])])),
  seg(0xc4, Buffer.alloc(20, 2))
];
// A progressive-style stream with escaped 0xFF, a restart marker, a table
// between scans and a second image appended after EOI.
function jpeg(width, height, data = Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56])) {
  const [soi, ...rest] = kept(width, height);
  const image = Buffer.concat([soi,
    seg(0xe1, GPS_EXIF),
    seg(0xe1, Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>', 'latin1')),
    seg(0xe0, Buffer.concat([Buffer.from('JFXX\0\x10', 'latin1'), Buffer.from([0xff, 0xd8]), seg(0xe1, GPS_EXIF)])),
    seg(0xe2, Buffer.from('MPF\0mpf', 'latin1')),
    seg(0xed, Buffer.from('Photoshop 3.0\0', 'latin1')),
    seg(0xfe, Buffer.from('comment')),
    ...rest, SOS, data, seg(0xc4, Buffer.alloc(5, 3)), SOS, Buffer.from([0x78, 0xff, 0xd9])]);
  return Buffer.concat([image, Buffer.from([0xff, 0xd8]), seg(0xe1, GPS_EXIF), Buffer.from([0xff, 0xd9])]);
}
function png(width, height) {
  const zlib = require('node:zlib');
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const frame = Buffer.alloc(body.length + 8);
    frame.writeUInt32BE(data.length, 0);
    body.copy(frame, 4);
    frame.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return frame;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height, 0x80);
  for (let y = 0; y < height; y++) rows[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
function preview(n, bytes, small = false) {
  const file = small
    ? path.join(derivatives, 'masters', '0', id(n) + '_4_5005_c.jpeg')
    : path.join(derivatives, '0', id(n) + '_1_105_c.jpeg');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

fs.mkdirSync(database, { recursive: true });
fs.writeFileSync(path.join(database, 'DataModelVersion.plist'), plist(5001));
const db = new DatabaseSync(path.join(database, 'Photos.sqlite'));
db.exec(`
  CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT, ZDATECREATED REAL, ZKIND INTEGER, ZWIDTH INTEGER,
    ZHEIGHT INTEGER, ZFAVORITE INTEGER, ZTRASHEDSTATE INTEGER, ZHIDDEN INTEGER, ZVISIBILITYSTATE INTEGER, ZLATITUDE REAL);
  CREATE TABLE ZADDITIONALASSETATTRIBUTES (Z_PK INTEGER PRIMARY KEY, ZASSET INTEGER, ZTITLE TEXT,
    ZORIGINALFILENAME TEXT, ZASSETDESCRIPTION INTEGER);
  CREATE TABLE ZASSETDESCRIPTION (Z_PK INTEGER PRIMARY KEY, ZLONGDESCRIPTION TEXT);
  CREATE TABLE ZKEYWORD (Z_PK INTEGER PRIMARY KEY, ZTITLE TEXT);
  CREATE TABLE Z_1KEYWORDS (Z_1ASSETATTRIBUTES INTEGER, Z_53KEYWORDS INTEGER);
  CREATE TABLE ZGENERICALBUM (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT, ZTITLE TEXT, ZKIND INTEGER, ZTRASHEDSTATE INTEGER);
  CREATE TABLE Z_34ASSETS (Z_34ALBUMS INTEGER, Z_3ASSETS INTEGER);`);
const seconds = iso => (Date.parse(iso) - 978307200000) / 1000;
const asset = db.prepare('INSERT INTO ZASSET VALUES (?, ?, ?, ?, 4000, 3000, ?, ?, ?, ?, 47.6)');
const attrs = db.prepare('INSERT INTO ZADDITIONALASSETATTRIBUTES VALUES (?, ?, ?, ?, ?)');
// n, date, kind (1 video), favorite, trashed, hidden, visibility, title, description
for (const [n, date, kind, favorite, trashed, hidden, visibility, title, description] of [
  [1, '2026-06-02T19:00:00.002Z', 0, 1, 0, 0, 0, 'Álbum de Agua', null],
  [2, '2026-06-01T05:00:00Z', 0, 0, 0, 0, 0, null, null],
  [3, '2026-06-03T12:00:00Z', 0, 0, 0, 1, 0, 'agua', null],
  [4, '2026-06-04T12:00:00Z', 0, 0, 1, 0, 0, null, null],
  [5, '2026-06-05T12:00:00Z', 0, 0, 0, 0, 2, null, null],
  [6, '2026-05-20T12:00:00Z', 1, 0, 0, 0, 0, null, null],
  [7, '2026-05-10T12:00:00Z', 0, 0, 0, 0, 0, null, 'Gas meter reading'],
  [8, '2026-04-01T12:00:00Z', 0, 0, 0, 0, 0, null, null],
  [9, '2026-03-01T12:00:00Z', 0, 0, 0, 0, 0, 'ΚΟΣΜΟΣ', null],
  [10, '1983-11-06T07:32:23.609Z', 0, 0, 0, 0, 0, 'Straße', null]
]) {
  asset.run(n, id(n), seconds(date), kind, favorite, trashed, hidden, visibility);
  attrs.run(n, n, title, 'IMG_000' + n + '.HEIC', description ? n : null);
  if (description) db.prepare('INSERT INTO ZASSETDESCRIPTION VALUES (?, ?)').run(n, description);
}
db.prepare('UPDATE ZASSET SET ZDATECREATED = 802119600.0029999 WHERE Z_PK = 1').run(); // just under .003Z
db.prepare('INSERT INTO ZKEYWORD VALUES (1, ?)').run('50%_off');
db.prepare('INSERT INTO Z_1KEYWORDS VALUES (2, 1)').run();
for (const [pk, uuid, title, kind, trashed] of [[1, ALBUM.meters, 'Meters', 2, 0], [2, ALBUM.bills, 'Bills', 2, 0],
  [3, ALBUM.trashed, 'Old', 2, 1], [4, ALBUM.smart, 'Smart', 1507, 0]]) {
  db.prepare('INSERT INTO ZGENERICALBUM VALUES (?, ?, ?, ?, ?)').run(pk, uuid, title, kind, trashed);
}
for (const n of [1, 3, 6]) db.prepare('INSERT INTO Z_34ASSETS VALUES (1, ?)').run(n);
db.prepare('INSERT INTO Z_34ASSETS VALUES (3, 1)').run();
db.close();

// Photos' search index, with the columns search-photos reads.
const searchIndex = path.join(database, 'search', 'leo.sqlite');
const lexemeIds = (...list) => {
  const bytes = Buffer.alloc(list.length * 4);
  list.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
  return bytes;
};
fs.mkdirSync(path.dirname(searchIndex));
const leo = new DatabaseSync(searchIndex);
leo.exec(`CREATE TABLE items (pk INTEGER PRIMARY KEY, identifier TEXT UNIQUE, type INTEGER, lexeme_ids BLOB);
  CREATE TABLE lexicon (pk INTEGER PRIMARY KEY, lexeme_id INTEGER, type INTEGER, category INTEGER, content TEXT)`);
// lexeme id, type (2 for Photos' plurals and synonyms), category, content
for (const row of [[1, 1, 4000, 'Dog'], [1, 2, 4000, 'Dogs'], [3, 1, 4000, 'Beach'], [4, 1, 2060, 'Sunset Beach'],
  [262, 1, 8080, 'Harbour Agua'], [7, 1, 4130, 'Passport'], [8, 1, 11010, 'Jane Roe'], [9, 1, 11000, 'Driver License'],
  [15, 1, 4030, 'Unlisted'], [16, 1, 4000, null]]) {
  leo.prepare('INSERT INTO lexicon (lexeme_id, type, category, content) VALUES (?, ?, ?, ?)').run(...row);
}
// Items the library hides, deletes or makes invisible, and one it lacks, also match dog.
for (const [n, lexemes] of [[1, [1, 3]], [2, [3, 15]], [3, [1, 3]], [4, [1, 3]], [5, [1]], [6, [4]], [7, [262]],
  [8, [7, 8, 9]], [99, [1]]]) {
  leo.prepare('INSERT INTO items (identifier, type, lexeme_ids) VALUES (?, 1, ?)').run(id(n), lexemeIds(...lexemes));
}
// Rows for albums, memories and other non-photo items are neither matched nor checked.
leo.prepare('INSERT INTO items (identifier, type, lexeme_ids) VALUES (?, 2, NULL)').run(ALBUM.meters);
leo.close();

preview(1, jpeg(600, 400));
preview(2, jpeg(480, 360), true);
preview(9, jpeg(800, 600, Buffer.alloc(1024 * 1024 + 1, 0x11)));
preview(10, Buffer.from('not a jpeg'));

const tool = name => photosTools.find(t => t.name === name);
const parse = (name, args) => z.object(tool(name).inputSchema).safeParse(args);
const call = (name, args = {}, ctx) => tool(name).handler(z.object(tool(name).inputSchema).parse(args), ctx);
const ids = result => result.structuredContent.items.map(item => Number(item.id.slice(0, 8)));
const text = result => result.content[0].text;

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test('every Photos tool is read-only and validates its bounds', () => {
  assert.deepEqual(photosTools.map(t => t.name), ['list-photo-albums', 'search-photos', 'view-photo']);
  for (const t of photosTools) {
    assert.deepEqual(t.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
  }
  assert.ok(!parse('list-photo-albums', { limit: 201 }).success);
  assert.ok(!parse('search-photos', { limit: 101 }).success);
  assert.ok(!parse('search-photos', { query: '   ' }).success);
  assert.ok(!parse('search-photos', { query: 'x'.repeat(101) }).success);
  assert.ok(!parse('search-photos', { start: 'June 1' }).success);
  assert.ok(!parse('search-photos', { start: '2026-06-01T00:00:00.0001Z' }).success);
  assert.ok(parse('search-photos', { start: '2026-06-01T00:00:00.001Z' }).success);
  assert.ok(!parse('search-photos', { albumId: 'Meters' }).success);
  assert.ok(!parse('view-photo', { id: ALBUM.meters.toLowerCase() }).success);
  assert.ok(!parse('view-photo', { id: '../' + id(1) }).success);
  assert.ok(!parse('view-photo', { id: id(1), maxDimension: 1025 }).success);
  assert.ok(!parse('view-photo', { id: id(1), maxDimension: 127 }).success);
});

test('all Photos tools require macOS 27 before looking for a library', async t => {
  const homeLookup = t.mock.method(os, 'homedir');
  for (const version of ['15.8.4', '26.1']) {
    const tools = toolsOn(version);
    assert.equal(tools.length, 3);
    for (const tool of tools) {
      const result = await tool.handler({ id: id(1), limit: 1, maxDimension: 128 });
      assert.equal(result.isError, true);
      assert.match(text(result), /requires macOS 27/);
    }
  }
  assert.equal(homeLookup.mock.callCount(), 0);
});

test('schema 5001 from macOS 15 and 26 is refused even for a direct preview', async () => {
  // Check each relationship independently. Both names vary in the public
  // macOS 15.4.1 and 26.1 osxphotos libraries, despite the same schema number.
  const writer = new DatabaseSync(path.join(database, 'Photos.sqlite'));
  const albumTable = (from, to) => writer.exec(`ALTER TABLE ${from} RENAME TO ${to}`);
  const keywordColumn = (from, to) => writer.exec(`ALTER TABLE Z_1KEYWORDS RENAME COLUMN ${from} TO ${to}`);
  try {
    for (const [rename, current, previous] of [
      [albumTable, 'Z_34ASSETS', 'Z_30ASSETS'],
      [albumTable, 'Z_34ASSETS', 'Z_33ASSETS'],
      [keywordColumn, 'Z_53KEYWORDS', 'Z_47KEYWORDS'],
      [keywordColumn, 'Z_53KEYWORDS', 'Z_52KEYWORDS']
    ]) {
      rename(current, previous);
      try {
        for (const name of ['list-photo-albums', 'search-photos', 'view-photo']) {
          const result = await call(name, name === 'view-photo' ? { id: id(1) } : {});
          assert.equal(result.isError, true);
          assert.match(text(result), /version is not supported/);
        }
      } finally {
        rename(previous, current);
      }
    }
  } finally {
    writer.close();
  }
});

test('list-photo-albums lists visible user albums with visible item counts', async () => {
  const first = await call('list-photo-albums', { limit: 1, offset: 0 });
  assert.deepEqual(first.structuredContent.items, [{ id: ALBUM.bills, name: 'Bills', itemCount: 0 }]);
  assert.equal(first.structuredContent.totalAvailable, 2);
  assert.equal(first.structuredContent.nextOffset, 1);
  const second = await call('list-photo-albums', { offset: 1 });
  assert.deepEqual(second.structuredContent.items, [{ id: ALBUM.meters, name: 'Meters', itemCount: 2 }]);
  assert.equal(second.structuredContent.hasMore, false);
});

test('search-photos returns visible items newest first without location', async () => {
  const result = await call('search-photos', { offset: 0 });
  assert.deepEqual(ids(result), [1, 2, 6, 7, 8, 9, 10]);
  assert.equal(result.structuredContent.totalAvailable, 7);
  assert.deepEqual(result.structuredContent.items[0], {
    id: id(1), date: '2026-06-02T19:00:00.002Z', filename: 'IMG_0001.HEIC', mediaType: 'photo',
    width: 4000, height: 3000, favorite: true, albums: ['Meters']
  });
  assert.doesNotMatch(text(result), /47\.6|latitude/i);
  const page = await call('search-photos', { limit: 2, offset: 2 });
  assert.deepEqual(ids(page), [6, 7]);
  assert.equal(page.structuredContent.nextOffset, 4);
});

test('search-photos dates use the Mac time zone and reject an empty window', async () => {
  assert.deepEqual(ids(await call('search-photos', { start: '2026-06-01' })), [1]);
  assert.deepEqual(ids(await call('search-photos', { start: '2026-06-01T00:00:00Z' })), [1, 2]);
  assert.deepEqual(ids(await call('search-photos', { start: '2026-05-15', end: '2026-06-01' })), [2, 6]);
  assert.deepEqual(ids(await call('search-photos', { start: (await call('search-photos', { limit: 1 })).structuredContent.items[0].date, end: '2026-06-03' })), [1]);
  assert.deepEqual(ids(await call('search-photos', { end: '2026-05-10T05:00:00' })), [8, 9, 10]);
  assert.deepEqual((await call('search-photos', { end: '2001-01-01' })).structuredContent.items.map(item => item.date), ['1983-11-06T07:32:23.609Z']);
  const empty = await call('search-photos', { start: '2026-06-01', end: '2026-06-01' });
  assert.equal(empty.isError, true);
  assert.match(text(empty), /start must be earlier than end/);
});

test('search-photos returns a null date for a capture time outside the Date range', async () => {
  const writer = new DatabaseSync(path.join(database, 'Photos.sqlite'));
  writer.prepare('UPDATE ZASSET SET ZDATECREATED = 82665413681585 WHERE Z_PK = 8').run();
  try {
    const [item] = (await call('search-photos', { limit: 1 })).structuredContent.items;
    assert.deepEqual([item.id, item.date], [id(8), null]);
  } finally {
    writer.prepare('UPDATE ZASSET SET ZDATECREATED = ? WHERE Z_PK = 8').run(seconds('2026-04-01T12:00:00Z'));
    writer.close();
  }
});

test('search-photos filters combine and refuse an unknown album', async () => {
  assert.deepEqual(ids(await call('search-photos', { favoritesOnly: true })), [1]);
  assert.deepEqual(ids(await call('search-photos', { mediaType: 'video' })), [6]);
  assert.deepEqual(ids(await call('search-photos', { albumId: ALBUM.meters })), [1, 6]);
  assert.deepEqual(ids(await call('search-photos', { albumId: ALBUM.meters, mediaType: 'photo' })), [1]);
  for (const albumId of [ALBUM.trashed, ALBUM.smart, id(99)]) {
    const missing = await call('search-photos', { albumId });
    assert.equal(missing.isError, true);
    assert.match(text(missing), /Album not found/);
  }
});

test('search-photos matches text literally and ignores case beyond ASCII', async () => {
  assert.deepEqual(ids(await call('search-photos', { query: 'ÁLBUM' })), [1]);
  assert.deepEqual(ids(await call('search-photos', { query: 'agua' })), [1, 7]);
  assert.deepEqual(ids(await call('search-photos', { query: 'GAS METER' })), [7]);
  assert.deepEqual(ids(await call('search-photos', { query: 'ΚΟΣ' })), [9]);
  assert.deepEqual(ids(await call('search-photos', { query: 'strasse' })), [10]);
  assert.deepEqual(ids(await call('search-photos', { query: 'STRAẞE' })), [10]);
  assert.deepEqual(ids(await call('search-photos', { query: '%' })), [2]);
  assert.deepEqual(ids(await call('search-photos', { query: '_' })), [2]);
  assert.deepEqual(ids(await call('search-photos', { query: 'nothing' })), []);
});

test('search-photos query also matches every word Photos’ search index holds, never ID documents', async () => {
  const before = fs.readFileSync(searchIndex);
  for (const [query, expected] of [['dog', [1]], ['DOGS', [1]], ['dog beach', [1]], ['beach', [1, 2, 6]],
    ['sunset', [6]], ['harbour', [7]], ['meter dog', []], ['passport', []], ['roe', []], ['license', []],
    ['unlisted', []]]) {
    assert.deepEqual(ids(await call('search-photos', { query })), expected, query);
  }
  assert.deepEqual(ids(await call('search-photos', { query: 'beach', mediaType: 'video' })), [6]);
  assert.deepEqual(fs.readFileSync(searchIndex), before);
});

test('search-photos query keeps the literal search when the index is missing or unrecognised', async () => {
  const saved = fs.readFileSync(searchIndex);
  const literalOnly = async () => {
    assert.deepEqual(ids(await call('search-photos', { query: 'dog' })), []);
    assert.deepEqual(ids(await call('search-photos', { query: 'agua' })), [1]);
  };
  try {
    fs.rmSync(searchIndex);
    await literalOnly();
    assert.ok(!fs.existsSync(searchIndex));
    for (const [change, ...args] of [['ALTER TABLE items RENAME COLUMN lexeme_ids TO ids'],
      ['ALTER TABLE lexicon RENAME COLUMN content TO text'],
      ...[null, 'text', Buffer.from([1, 0, 0]), lexemeIds(9, 7)].map(value =>
        ['UPDATE items SET lexeme_ids = ? WHERE identifier = ?', value, id(8)])]) {
      fs.writeFileSync(searchIndex, saved);
      const writer = new DatabaseSync(searchIndex);
      writer.prepare(change).run(...args);
      writer.close();
      await literalOnly();
    }
    fs.writeFileSync(searchIndex, saved);
    const writer = new DatabaseSync(searchIndex);
    writer.exec('BEGIN EXCLUSIVE');
    try {
      assert.match(text(await call('search-photos', { query: 'dog' })), /library is busy/);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
  } finally {
    fs.writeFileSync(searchIndex, saved);
  }
});

function segments(bytes) {
  const found = [];
  for (let i = 2; bytes[i + 1] !== 0xda; i += 2 + bytes.readUInt16BE(i + 2)) found.push(bytes[i + 1]);
  return found;
}

test('stripJpeg keeps decoding data and the ICC profile only', () => {
  const { bytes, width, height } = stripJpeg(jpeg(600, 400));
  assert.deepEqual([width, height], [600, 400]);
  assert.deepEqual(bytes, Buffer.concat([...kept(600, 400), SOS,
    Buffer.from([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]), seg(0xc4, Buffer.alloc(5, 3)), SOS, Buffer.from([0x78, 0xff, 0xd9])]));
  for (const marker of ['Exif', 'xap', 'JFXX', 'MPF', 'Photoshop', 'comment']) assert.ok(!bytes.includes(marker), marker);
  const between = Buffer.concat([...kept(10, 10), SOS, Buffer.from([1]), seg(0xe1, GPS_EXIF), Buffer.from([0xff, 0xd9])]);
  assert.throws(() => stripJpeg(between), /not a supported JPEG/);
  const [soi, ...rest] = kept(10, 10);
  // A fill byte makes FF E1 read as a 0xE100-byte segment that would swallow the Exif.
  const exif = seg(0xe1, GPS_EXIF);
  const filled = Buffer.concat([soi, Buffer.from([0xff]), exif, Buffer.alloc(0xe101 - exif.length),
    ...rest, SOS, Buffer.from([1, 0xff, 0xd9])]);
  assert.throws(() => stripJpeg(filled), /not a supported JPEG/);
  // TEM has no length, so its next two bytes must not be read as one.
  const tem = Buffer.concat([...kept(10, 10), SOS, Buffer.from([1, 0xff, 0x01]), u16(exif.length + 2), exif, Buffer.from([0xff, 0xd9])]);
  assert.throws(() => stripJpeg(tem), /not a supported JPEG/);
  assert.throws(() => stripJpeg(Buffer.concat(kept(10, 10))), /not a supported JPEG/);
});

test('view-photo returns a local preview without metadata', async () => {
  const large = await call('view-photo', { id: id(1) });
  assert.equal(large.content[0].type, 'image');
  assert.equal(large.content[0].mimeType, 'image/jpeg');
  const bytes = Buffer.from(large.content[0].data, 'base64');
  assert.deepEqual(bytes, stripJpeg(jpeg(600, 400)).bytes);
  const small = Buffer.from((await call('view-photo', { id: id(2) })).content[0].data, 'base64');
  assert.deepEqual(segments(small), [0xe0, 0xe2, 0xdb, 0xc0, 0xc4]);
});

test('view-photo refuses hidden items, videos, missing previews and oversized output', async () => {
  for (const [n, message] of [[3, /Photo not found/], [4, /Photo not found/], [5, /Photo not found/], [99, /Photo not found/],
    [6, /Videos are not returned/], [7, /no local preview\. Nothing was downloaded/],
    [8, /no local preview/], [9, /exceeds 1 MiB/], [10, /not a supported JPEG/]]) {
    const result = await call('view-photo', { id: id(n) });
    assert.equal(result.isError, true, String(n));
    assert.match(text(result), message, String(n));
  }
});

test('view-photo downsizes with sips and never enlarges', async () => {
  const source = path.join(home, 'source.png');
  const converted = path.join(home, 'source.jpeg');
  fs.writeFileSync(source, png(400, 200));
  require('node:child_process').execFileSync('/usr/bin/sips', ['-s', 'format', 'jpeg', source, '--out', converted], { stdio: 'ignore' });
  const real = fs.readFileSync(converted);
  preview(8, Buffer.concat([real.subarray(0, 2), seg(0xe1, GPS_EXIF), real.subarray(2)]));
  const before = fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('icloud-mcp-photo-')).length;
  const resized = Buffer.from((await call('view-photo', { id: id(8), maxDimension: 128 })).content[0].data, 'base64');
  const image = stripJpeg(resized);
  assert.deepEqual([image.width, image.height], [128, 64]);
  assert.ok(!resized.includes('Exif'));
  const same = Buffer.from((await call('view-photo', { id: id(8), maxDimension: 1024 })).content[0].data, 'base64');
  assert.deepEqual([stripJpeg(same).width, stripJpeg(same).height], [400, 200]);
  assert.equal(fs.readdirSync(os.tmpdir()).filter(name => name.startsWith('icloud-mcp-photo-')).length, before);
  fs.rmSync(path.join(derivatives, '0', id(8) + '_1_105_c.jpeg'));
});

test('view-photo reports a sips timeout and a cancelled request', async () => {
  const controller = new AbortController();
  sips = (file, args, options, callback) => {
    assert.deepEqual([file, options.timeout, options.killSignal, options.env], ['/usr/bin/sips', 10000, 'SIGKILL', { PATH: '/usr/bin:/bin' }]);
    assert.ok(options.signal === controller.signal && !args.some(arg => arg.startsWith(library)), 'request signal, private copy');
    setImmediate(() => callback(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' })));
  };
  try {
    const slow = await call('view-photo', { id: id(1), maxDimension: 128 }, { mcpReq: { signal: controller.signal } });
    assert.match(text(slow), /timed out/);
  } finally {
    sips = undefined;
  }
  controller.abort();
  const cancelled = await call('view-photo', { id: id(1) }, { mcpReq: { signal: controller.signal } });
  assert.match(text(cancelled), /cancelled/);
});

test('Photos refuses CLOUD mode, a missing library, an unknown schema and denied access without leaking paths', async () => {
  const logged = [];
  const log = console.error;
  console.error = (...args) => logged.push(args.join(' '));
  const versionFile = path.join(database, 'DataModelVersion.plist');
  try {
    mode.setMode('cloud');
    for (const t of photosTools) assert.match(text(await t.handler({ id: id(1), maxDimension: 1024, limit: 1 })), /only available in LOCAL mode/);
    mode.setMode('local');

    fs.writeFileSync(versionFile, plist(5002));
    assert.match(text(await call('search-photos')), /version is not supported/);
    fs.writeFileSync(versionFile, plist(5001));

    fs.chmodSync(versionFile, 0);
    assert.match(text(await call('list-photo-albums')), /Grant Full Disk Access/);
    fs.chmodSync(versionFile, 0o644);

    fs.renameSync(library, library + '.moved');
    assert.match(text(await call('view-photo', { id: id(1) })), /No Photos library/);
    fs.renameSync(library + '.moved', library);

    fs.renameSync(path.join(database, 'Photos.sqlite'), path.join(database, 'Other.sqlite'));
    assert.match(text(await call('search-photos')), /request failed/);
    fs.renameSync(path.join(database, 'Other.sqlite'), path.join(database, 'Photos.sqlite'));
  } finally {
    console.error = log;
    mode.setMode('local');
  }
  assert.deepEqual(logged.filter(line => / Error: /.test(line)), ['[search-photos] Error: VERSION',
    '[list-photo-albums] Error: DENIED', '[view-photo] Error: NO_LIBRARY', '[search-photos] Error: FAILED']);
  assert.ok(logged.every(line => !line.includes(home)), 'stderr leaks a path');
});
