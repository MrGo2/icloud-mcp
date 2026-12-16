// Keep physical lines intact for conditional edits, unfold only for parsing.
function records(data) {
  return data.split(/\r?\n(?![ \t])/).map(raw => {
    const line = raw.replace(/\r?\n[ \t]/g, '');
    let quoted = false;
    let i = 0;
    for (; i < line.length; i++) {
      if (line[i] === '"') quoted = !quoted;
      if (!quoted && line[i] === ':') break;
    }
    if (i === line.length) return { raw };
    const header = line.slice(0, i);
    const [key, ...params] = header.match(/(?:[^;"]|"[^"]*")+/g) || [''];
    const dot = key.indexOf('.');
    const group = key.slice(0, dot < 0 ? 0 : dot).toLowerCase();
    const name = key.slice(dot + 1).toUpperCase();
    const types = params.filter(p => /^type=/i.test(p))
      .flatMap(p => p.slice(5).replace(/"/g, '').toLowerCase().split(','));
    return { raw, header, group, name, params, types, value: line.slice(i + 1) };
  });
}

function decode(value) {
  return value.replace(/\\([nN,;\\])/g, (_, c) => /[nN]/.test(c) ? '\n' : c);
}

function components(value) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '\\') i++;
    else if (value[i] === ';') {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  return [...parts, value.slice(start)];
}

function parseVCard(data, url) {
  if (typeof data !== 'string') return null;
  const lines = records(data);
  const labels = new Map(lines.filter(r => r.group && r.name === 'X-ABLABEL')
    .map(r => [r.group, decode(r.value).replace(/^_\$!<(.*)>!\$_$/, '$1')]));
  const contact = {
    url, uid: '', displayName: '', firstName: '', lastName: '', organization: '', title: '', notes: '',
    emails: [], phones: [], addresses: [], dates: [], urls: [], relatedNames: [],
    socialProfiles: [], instantMessages: [], otherProperties: []
  };
  for (const { name, header, group, types, value } of lines) {
    if (!name || ['BEGIN', 'VERSION', 'END', 'PHOTO'].includes(name)) continue;
    const label = labels.get(group);
    const type = label?.toLowerCase() || types.find(t => !['internet', 'voice', 'pref'].includes(t))
      || types[0] || 'other';
    const text = decode(value);
    const entry = { type, types, value: text, ...(label && { label }), header };
    switch (name) {
      case 'UID': contact.uid = text; break;
      case 'FN': contact.displayName = text; break;
      case 'N':
        [contact.lastName = '', contact.firstName = '', contact.middleName = '', contact.prefix = '', contact.suffix = '']
          = components(value).map(decode);
        break;
      case 'ORG':
        [contact.organization, contact.department = '', ...contact.units] = components(value).map(decode);
        break;
      case 'TITLE': contact.title = text; break;
      case 'NOTE': contact.notes = text; break;
      case 'NICKNAME': contact.nickname = text; break;
      case 'BDAY': contact.birthday = text; break;
      case 'EMAIL': contact.emails.push(entry); break;
      case 'TEL': contact.phones.push(entry); break;
      case 'ADR': {
        const [poBox, extended, street, city, state, zip, country] = components(value).map(decode);
        contact.addresses.push({ ...entry, poBox, extended, street, city, state, zip, country });
        break;
      }
      case 'ANNIVERSARY':
      case 'X-ABDATE': contact.dates.push(entry); break;
      case 'URL': contact.urls.push(entry); break;
      case 'RELATED':
      case 'X-ABRELATEDNAMES': contact.relatedNames.push(entry); break;
      case 'SOCIALPROFILE':
      case 'X-SOCIALPROFILE': contact.socialProfiles.push(entry); break;
      case 'IMPP':
      case 'X-IMPP': contact.instantMessages.push(entry); break;
      case 'X-ABLABEL': if (group) break;
      default: contact.otherProperties.push({ header, value });
    }
  }
  contact.displayName ||= [contact.firstName, contact.lastName].join(' ').trim();
  return contact;
}


/**
 * Encode value for vCard
 */
function encodeVCardValue(value) {
  if (!value) return '';
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

// URI-valued TEL has its own delimiters. Only accept global numbers with an
// optional numeric extension, without attempting to interpret local numbers.
function phoneURI(value) {
  const match = /^(?:tel:)?(\+\d+)(?:;ext=(\d+))?$/i.exec(value);
  if (!match) return undefined;
  return 'tel:' + match[1] + (match[2] ? ';ext=' + match[2] : '');
}

function phoneType(line) {
  const values = line.params.filter(p => /^value=/i.test(p));
  if (!values.length) return 'text';
  if (values.length === 1 && /^value=(uri|"uri")$/i.test(values[0])) return 'uri';
  if (values.length === 1 && /^value=(text|"text")$/i.test(values[0])) return 'text';
  return 'unsupported';
}

// Edit only the requested logical lines. Never serialize the parsed contact:
// its projection cannot represent arbitrary vendor extensions or binary data.
function mergeVCard(data, edits) {
  const eol = data.includes('\r\n') ? '\r\n' : '\n';
  const lines = records(data);
  const matching = name => lines.filter(line => line.name === name);
  const end = matching('END')[0];
  if (/[\r\n]/.test(data.split(eol).join('')) ||
      matching('BEGIN').length !== 1 || matching('END').length !== 1 ||
      lines[0].raw.toUpperCase() !== 'BEGIN:VCARD' || end.raw.toUpperCase() !== 'END:VCARD' ||
      lines.slice(lines.indexOf(end) + 1).some(l => l.raw) ||
      matching('UID').length !== 1 || matching('VERSION').length !== 1 ||
      !['3.0', '4.0'].includes(matching('VERSION')[0].value) ||
      lines.some(l => l.raw && !l.name)) {
    throw new Error('Unsupported or ambiguous vCard');
  }
  function write(line, header, value) {
    if (line && line.value === value) return;
    if (line?.params.some(p => /^(encoding|charset)=/i.test(p))) {
      throw new Error('Cannot safely edit encoded vCard properties');
    }
    const raw = (line?.header || header) + ':' + value;
    if (line) line.raw = raw;
    else lines.splice(lines.indexOf(end), 0, { raw });
  }

  let requested = false;
  for (const [name, fields] of [['N', ['lastName', 'firstName']], ['ORG', ['organization']],
    ['TITLE', ['title']], ['NOTE', ['notes']]]) {
    if (!fields.some(field => edits[field] !== undefined)) continue;
    requested = true;
    const [line, duplicate] = matching(name);
    if (duplicate) throw new Error('Ambiguous vCard property: ' + name);
    if (name === 'TITLE' || name === 'NOTE') {
      write(line, name, encodeVCardValue(edits[fields[0]]));
      continue;
    }
    const parts = components(line?.value || '');
    if (name === 'N') while (parts.length < 5) parts.push('');
    fields.forEach((field, i) => {
      if (edits[field] !== undefined) parts[i] = encodeVCardValue(edits[field]);
    });
    write(line, name, parts.join(';'));
  }

  let missingSelector;
  for (const [name, field, selector, header] of [
    ['EMAIL', 'email', 'replaceEmail', 'EMAIL;TYPE=WORK'],
    ['TEL', 'phone', 'replacePhone', 'TEL;TYPE=CELL']
  ]) {
    const value = edits[field], target = edits[selector];
    if (value === undefined && target === undefined) continue;
    requested = true;
    if (!value?.trim() || (target !== undefined && !target.trim())) throw new Error('Invalid ' + field + ' edit');
    const entries = matching(name);
    const selected = entries.filter(line => decode(line.value) === target);
    if (selected.length > 1) throw new Error('Ambiguous ' + field + ' selector');
    const line = selected[0];
    const uri = name === 'TEL' && phoneURI(value);
    const type = name === 'TEL' && line ? phoneType(line) : undefined;
    const explicitURI = name === 'TEL' && /^tel:/i.test(value);
    if (type === 'unsupported' || (type === 'text' && explicitURI)) {
      throw new Error('Cannot safely replace this TEL value');
    }
    const writeURI = type === 'uri' || explicitURI;
    if (writeURI && !uri) throw new Error('Cannot safely write this TEL URI');

    // A v3 card may already contain a URI. Only a genuine URI destination
    // makes this a retry rather than an unsupported append or a text conflict.
    const hasURI = writeURI && entries.some(entry => phoneType(entry) === 'uri' &&
      /^tel:/i.test(entry.value) && phoneURI(entry.value) === uri);
    if (explicitURI && !line && !hasURI && matching('VERSION')[0].value !== '4.0') {
      throw new Error('Cannot safely add a TEL URI to vCard 3.0');
    }
    // Text escapes the extension delimiter. Compare its decoded value with
    // the requested destination, but keep URI syntax and selectors intact.
    const matches = entry => {
      const entryType = name === 'TEL' ? phoneType(entry) : 'text';
      const stored = entryType === 'text' ? decode(entry.value) : entry.value;
      return stored === value ||
        (uri && (writeURI || entryType === 'uri') && phoneURI(stored) === uri);
    };
    if (entries.some(matches)) {
      if (writeURI && !hasURI) throw new Error('Duplicate phone with incompatible TEL type');
      if (line && !matches(line)) throw new Error('Duplicate ' + field);
      if (target !== undefined && !selected.length) missingSelector = field;
      continue;
    }
    if (target !== undefined && !selected.length) throw new Error('Missing ' + field + ' replacement target');
    if (writeURI) {
      write(line, header + ';VALUE=uri', uri);
    } else {
      write(line, header, encodeVCardValue(value));
    }
  }
  if (!requested) throw new Error('At least one contact edit is required');
  const merged = lines.map(line => line.raw).join(eol);
  // A stale selector is consistent with a retry only if nothing would be written.
  if (missingSelector && merged !== data) throw new Error('Missing ' + missingSelector + ' replacement target');
  return merged;
}


// Keep binary data out of ordinary reads, even when PHOTO is a data URI.
function readPhoto(data) {
  const photos = records(data).filter(line => line.name === 'PHOTO' && line.value);
  for (const { value, params } of photos) {
    const uri = /^data:image\/[^,;]+(?:;[^,;]+)*;base64,(.+)$/i.exec(value);
    if (uri) return uri[1];
    if (params.some(p => /^encoding="?(b|base64)"?$/i.test(p))) return value;
  }
  if (photos.length) throw new Error('Photo is not embedded. External image URLs are not retrieved.');
  return null;
}

// Fold on UTF-8 code point boundaries. The continuation space counts as one octet.
function foldLine(line) {
  let output = '';
  let size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 75) {
      output += '\r\n ';
      size = 1;
    }
    output += char;
    size += bytes;
  }
  return output;
}

function buildVCard(data, uid) {
  const enc = encodeVCardValue;
  const join = parts => parts.map(enc).join(';');
  const { firstName, lastName, middleName, prefix, suffix, organization, department } = data;
  const fullName = [prefix, firstName, middleName, lastName, suffix].filter(Boolean).join(' ');
  const lines = [
    'BEGIN:VCARD', 'VERSION:3.0', 'UID:' + enc(uid),
    'FN:' + enc(data.displayName || fullName),
    'N:' + join([lastName, firstName, middleName, prefix, suffix])
  ];
  if (data.email) lines.push('EMAIL;TYPE=INTERNET:' + enc(data.email));
  if (data.phone) lines.push('TEL;TYPE=CELL:' + enc(data.phone));
  if (organization || department) lines.push('ORG:' + (department ? join([organization, department]) : enc(organization)));
  if (data.title) lines.push('TITLE:' + enc(data.title));
  if (data.notes) lines.push('NOTE:' + enc(data.notes));
  if (data.nickname) lines.push('NICKNAME:' + enc(data.nickname));
  if (data.birthday) lines.push('BDAY;VALUE=date:' + enc(data.birthday));

  let group = 0;
  function labelled(property, value, label) {
    const id = 'item' + (++group) + '.';
    lines.push(id + property + ':' + value);
    if (label) lines.push(id + 'X-ABLabel:' + enc(label));
  }
  if (data.anniversary) labelled('X-ABDATE', enc(data.anniversary), '_$!<Anniversary>!$_');
  for (const [field, property] of [['emails', 'EMAIL;TYPE=INTERNET'], ['phones', 'TEL'],
    ['urls', 'URL'], ['relatedNames', 'X-ABRELATEDNAMES']]) {
    for (const item of data[field] || []) labelled(property, enc(item.value), item.label);
  }
  for (const item of data.addresses || []) {
    const { street, city, state, zip, country } = item;
    labelled('ADR', join(['', '', street, city, state, zip, country]), item.label);
  }
  lines.push('END:VCARD');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

module.exports = { parseVCard, encodeVCardValue, mergeVCard, readPhoto, buildVCard };
