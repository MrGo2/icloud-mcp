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
    if (!name || ['BEGIN', 'VERSION', 'END'].includes(name)) continue;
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

module.exports = { parseVCard };
