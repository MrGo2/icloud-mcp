// Execute the generated JXA against a synthetic store and a failing Contacts.app.
const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const vm = require('node:vm');
const { z } = require('zod');
const executor = require('../utils/applescript');
const cloud = require('../contacts/carddav-client');
const { setMode } = require('../mode');

const nsArray = items => ({ isNil: () => false, count: items.length, objectAtIndex: index => items[index] });
const labeled = (label, value) => ({
  label, value,
  labeledValueBySettingValue(newValue) { return { ...this, value: newValue }; }
});
const keys = {
  Identifier: 'identifier', GivenName: 'givenName', FamilyName: 'familyName',
  OrganizationName: 'organizationName', JobTitle: 'jobTitle', EmailAddresses: 'emailAddresses',
  PhoneNumbers: 'phoneNumbers', DepartmentName: 'departmentName', PostalAddresses: 'postalAddresses',
  Birthday: 'birthday', Note: 'note', NamePrefix: 'namePrefix', MiddleName: 'middleName',
  NameSuffix: 'nameSuffix', Nickname: 'nickname', UrlAddresses: 'urlAddresses',
  Dates: 'dates', Relations: 'contactRelations', ImageData: 'imageData'
};
const work = '_$!<Work>!$_';
const mobile = '_$!<Mobile>!$_';
const detail = {
  identifier: 'fixture:read', givenName: 'Ada', familyName: 'Fixture',
  organizationName: 'Fable Works', jobTitle: 'Tester', departmentName: 'Quality',
  emailAddresses: [labeled(work, 'ada@example.test'), labeled('', 'other@example.test')],
  phoneNumbers: [labeled(mobile, { stringValue: '+1 (555) 010-0123' })],
  postalAddresses: [labeled('Studio', { street: '1 Fixture Lane', city: 'Test City', state: 'TS', postalCode: '00000', country: 'Testland' })],
  birthday: { isNil: () => false, year: 1992, month: 2, day: 29 }, note: 'Fictitious note'
};

let f;
function reset(rows = [], overrides = {}) {
  f = {
    contacts: rows.map(row => ({ container: 'default', ...row })),
    appCalls: 0, jxaCalls: 0, saveCalls: 0, auth: 3, noteAccess: false, ...overrides
  };
  setMode('local');
}

function fail(error, code) {
  Object.assign(error, { domain: 'CNErrorDomain', code });
  return false;
}

function fakeBridge() {
  const store = {
    enumerateContactsWithFetchRequestErrorUsingBlock(req, error, callback) {
      if (f.auth !== 3) return fail(error, 100);
      if (f.fetchFails) return fail(error, 2);
      if (req.keys.includes('note')) {
        assert(f.noteAccess, 'requested unauthorized note');
        if (f.noteRejected) return fail(error, 102);
      }
      assert.equal(req.unifyResults, false);
      const stop = [false];
      for (const [index, row] of f.contacts.entries()) {
        if (req.predicate && !req.predicate.some(id => (f.aliases?.[id] ?? id) === row.identifier)) continue;
        const defaults = {
          givenName: '', familyName: '', organizationName: '', jobTitle: '', departmentName: '',
          emailAddresses: [], phoneNumbers: [], postalAddresses: [], birthday: undefined, note: '',
          dates: [], urlAddresses: [], contactRelations: []
        };
        const target = { ...defaults, ...row };
        callback(new Proxy(target, {
          get(object, key) {
            if (key === 'mutableCopy') {
              const changes = {};
              return new Proxy({ identifier: row.identifier, index, changes }, {
                set(_, property, value) {
                  assert(req.keys.includes(property), 'wrote unfetched key: ' + String(property));
                  changes[property] = value;
                  return true;
                }
              });
            }
            if (key === 'isKeyAvailable') return name => req.keys.includes(name);
            const required = Array.isArray(object[key]);
            assert(req.keys.includes(key) || (req.keys.includes('fullName') && ['givenName', 'familyName', 'organizationName'].includes(key)), 'read unfetched key: ' + String(key));
            assert(key !== 'note' || f.noteAccess, 'read unauthorized note');
            return required ? nsArray(object[key]) : object[key];
          }
        }), stop);
        if (stop[0]) break;
      }
      return true;
    },
    containersMatchingPredicateError(ids, error) {
      if (f.auth !== 3) {
        fail(error, 100);
        return undefined;
      }
      return nsArray(['default', 'explicit', 'read-only']
        .filter(id => !ids || ids.includes(id)).map(identifier => ({ identifier })));
    },
    executeSaveRequestError(req, error) {
      f.saveCalls++;
      if (f.auth !== 3) return fail(error, 100);
      if (req.added) {
        const { contact, container } = req.added;
        if (container === 'read-only') return fail(error, 207);
        assert(['default', 'explicit'].includes(container ?? 'default'));
        assert(f.noteAccess || !contact.note, 'wrote unauthorized note');
        if (contact.note && f.noteRejected) return fail(error, 102);
        f.contacts.push({ ...contact, container: container ?? 'default' });
      } else if (req.updated) {
        if (f.updateFails) return fail(error, 207);
        const { index, changes } = req.updated;
        Object.assign(f.contacts[index], changes);
      } else {
        if (f.deleteFails) return fail(error, 206);
        const index = f.contacts.findIndex(row => row.identifier === req.deleted.identifier);
        assert(index >= 0);
        f.contacts.splice(index, 1);
      }
      return true;
    }
  };

  return Object.assign(value => value ?? { isNil() { return !this.domain; } }, {
    ...Object.fromEntries(Object.entries(keys).map(([name, value]) => ['CNContact' + name + 'Key', value])),
    CNErrorDomain: 'CNErrorDomain',
    CNErrorCodeAuthorizationDenied: '100',
    CNErrorCodeUnauthorizedKeys: '102',
    CNContactFormatterStyleFullName: '0',
    CNContactStore: { alloc: { init: store } },
    CNContactFetchRequest: { alloc: { initWithKeysToFetch: keys => ({ keys, unifyResults: true }) } },
    CNContact: { predicateForContactsWithIdentifiers: ids => ids },
    CNContainer: { predicateForContainersWithIdentifiers: ids => ids },
    CNContactFormatter: {
      descriptorForRequiredKeysForStyle: () => 'fullName',
      stringFromContactStyle: contact => [contact.givenName, contact.familyName].filter(Boolean).join(' ') || contact.organizationName
    },
    CNMutableContact: {
      alloc: { get init() {
        return new Proxy({ identifier: 'fixture:new' }, {
          set(target, property, value) {
            assert(property !== 'note' || f.noteAccess, 'set unauthorized note');
            target[property] = value;
            return true;
          }
        });
      } }
    },
    CNSaveRequest: { alloc: { get init() {
      return {
        addContactToContainerWithIdentifier(contact, container) {
          this.added = { contact, container: container.isNil?.() ? undefined : container };
        },
        updateContact(contact) { this.updated = contact; },
        deleteContact(contact) { this.deleted = contact; }
      };
    } } },
    CNLabeledValue: {
      labeledValueWithLabelValue: labeled,
      localizedStringForLabel: label => ({ [work]: 'work', [mobile]: 'mobile' })[label] || label
    },
    CNLabelWork: work,
    CNLabelDateAnniversary: 'Anniversary',
    CNContactRelation: { contactRelationWithName: name => ({ name }) },
    CNMutablePostalAddress: { alloc: { get init() { return {}; } } },
    NSDateComponents: { alloc: { get init() { return { isNil: () => false }; } } },
    CNLabelPhoneNumberMobile: mobile,
    CNPhoneNumber: { phoneNumberWithStringValue: stringValue => ({ stringValue }) },
    NSCalendarIdentifierGregorian: 'gregorian',
    NSCalendar: { alloc: { initWithCalendarIdentifier: () => ({
      dateFromComponents: components => ({ isNil: () => false, timeIntervalSince1970: components.ms / 1000 })
    }) } },
    SecTaskCreateFromSelf: () => ({}),
    SecTaskCopyValueForEntitlement: (_, key) => {
      assert.equal(key, 'com.apple.developer.contacts.notes');
      return f.noteAccess ? true : undefined;
    }
  });
}

function timeoutFromContactsApp() {
  f.appCalls++;
  throw new Error('Contacts.app Apple event timed out (-1712)');
}
const originalExecutor = { ...executor };
executor.runAppleScript = async script => {
  if (!f.captureLegacy) return timeoutFromContactsApp();
  f.legacyScript = script;
  return 'updated';
};
executor.runJXA = async script => {
  f.jxaCalls++;
  return vm.runInNewContext(script, {
    ObjC: { import: () => {}, unwrap: value => value },
    $: fakeBridge(), Application: timeoutFromContactsApp
  });
};
const local = require('../contacts/local-client');
Object.assign(executor, originalExecutor);
const { contactsTools } = require('../contacts');

function call(name, args) {
  const tool = contactsTools.find(tool => tool.name === name);
  return tool.handler(z.object(tool.inputSchema).parse(args));
}
function text(result) {
  return result.content[0].text;
}
function error(result, pattern) {
  assert.equal(result.isError, true, text(result));
  assert.match(text(result), pattern);
}
function items(result) {
  assert.equal(result.isError, undefined, text(result));
  assert.equal(result.structuredContent.total, result.structuredContent.items.length);
  return result.structuredContent.items;
}

afterEach(() => assert.equal(f.appCalls, 0, 'called Contacts.app'));

test('LOCAL list survives Contacts.app timeout', async () => {
  reset([detail]);
  assert.deepEqual(items(await call('list-contacts', {})).map(row => row.uid), ['fixture:read']);
});

test('LOCAL list counts, empty results and failure', async () => {
  reset([detail, ...Array.from({ length: 59 }, (_, i) => ({ identifier: 'early:' + i, givenName: 'Early' }))]);
  const defaultItems = items(await call('list-contacts', {}));
  assert.equal(defaultItems.length, 25);
  assert.deepEqual(defaultItems[0], {
    displayName: 'Ada Fixture', firstName: 'Ada', lastName: 'Fixture',
    emails: [{ value: 'ada@example.test', type: 'work' }, { value: 'other@example.test', type: 'email' }],
    phones: [{ value: '+1 (555) 010-0123', type: 'mobile' }],
    organization: 'Fable Works', title: 'Tester', notes: undefined, url: 'fixture:read', uid: 'fixture:read'
  });
  assert.equal(items(await call('list-contacts', { count: 1 })).length, 1);
  assert.equal(items(await call('list-contacts', { count: 50 })).length, 50);
  const last = (await call('list-contacts', { count: 25, offset: 50 })).structuredContent;
  assert.equal(last.totalAvailable, 60);
  assert.equal(last.total, 10);
  assert.equal(last.hasMore, false);
  assert.equal(last.nextOffset, undefined);
  const filtered = (await call('search-contacts', { query:'early', count:2, offset:50 })).structuredContent;
  assert.equal(filtered.totalAvailable, 59);
  assert.equal(filtered.nextOffset, 52);
  assert.equal(filtered.items[0].url, 'early:50');
  assert.equal(items(await call('list-contacts', { offset:60 })).length, 0);
  for (const count of [0, 51, 1.5, '2']) {
    assert.throws(() => call('list-contacts', { count }), z.ZodError);
    assert.throws(() => call('search-contacts', { count, query: 'early' }), z.ZodError);
  }
  reset();
  assert.deepEqual(items(await call('list-contacts', {})), []);
  f.fetchFails = true;
  error(await call('list-contacts', {}), /fetch/i);
});

test('LOCAL search matches each field independently and limits matches', async () => {
  reset([
    ...Array.from({ length: 55 }, (_, i) => ({ identifier: 'early:' + i, givenName: 'Early' })),
    detail, { identifier: 'fixture:literal', givenName: 'Other', phoneNumbers: [labeled(mobile, { stringValue: '9 ext A7' })] },
    { identifier: 'fixture:late', givenName: 'Ada Two' }, { identifier: 'fixture:escaped', givenName: 'Quotes " \\ \u2028\nFiction' }
  ]);
  for (const query of ['ADa Fix', 'FABLE', 'OTHER@EXAMPLE', '(555) 010', '5550100123', '555-010-0123']) {
    const [row, extra] = items(await call('search-contacts', { query, count: 2 }));
    assert.equal(row.uid, 'fixture:read', query);
    assert.equal(row.url, row.uid);
    assert.equal(row.displayName, 'Ada Fixture');
    assert.equal(extra, undefined);
  }
  assert.deepEqual(items(await call('search-contacts', { query: 'ext A7' })).map(row => row.uid), ['fixture:literal']);
  assert.deepEqual(items(await call('search-contacts', { query: 'ada', count: 1 })).map(row => row.uid), ['fixture:read']);
  assert.deepEqual(items(await call('search-contacts', { query: '" \\ \u2028\n' })).map(row => row.uid), ['fixture:escaped']);
  assert.equal(items(await call('search-contacts', { query: 'early' })).length, 25);
  assert.equal(items(await call('search-contacts', { query: 'early', count: 50 })).length, 50);
  assert.deepEqual(items(await call('search-contacts', { query: '55501' })), []);
  f.fetchFails = true;
  error(await call('search-contacts', { query: 'ada' }), /fetch/i);
});

test('LOCAL read preserves labeled fields with and without note access', async () => {
  reset([detail]);
  const expected = {
    id: 'fixture:read', name: 'Ada Fixture', firstName: 'Ada', lastName: 'Fixture',
    organization: 'Fable Works', jobTitle: 'Tester', department: 'Quality',
    note: '', birthday: '1992-02-29T00:00:00.000Z',
    emails: [{ label: 'work', value: 'ada@example.test' }, { label: 'email', value: 'other@example.test' }],
    phones: [{ label: 'mobile', value: '+1 (555) 010-0123' }],
    addresses: [{ label: 'Studio', street: '1 Fixture Lane', city: 'Test City', state: 'TS', zip: '00000', country: 'Testland' }]
  };
  assert.deepEqual(await local.readContact(detail.identifier), expected);
  const response = text(await call('read-contact', { contactUrl: detail.identifier }));
  assert.match(response, /Department: Quality/);
  assert.match(response, /1 Fixture Lane/);
  assert.match(response, /Birthday: 1992-02-29T00:00:00.000Z/);
  assert.match(response, /Notes: \(none\)/);
  f.noteAccess = true;
  assert.deepEqual(await local.readContact(detail.identifier), { ...expected, note: 'Fictitious note' });
  f.noteRejected = true;
  assert.deepEqual(await local.readContact(detail.identifier), expected);
});

test('LOCAL create chooses the exact account and keeps the supplied fields', async () => {
  for (const accountId of [undefined, 'explicit']) {
    reset([], { noteAccess: true });
    const data = {
      displayName: 'New "Fiction" \\ \u2028\nName', email: 'new@example.test', phone: '+1 555 0100',
      organization: 'Fable Works', title: 'Tester', notes: 'Fictitious note', accountId
    };
    const response = await call('create-contact', data);
    assert.equal(response.isError, undefined, text(response));
    assert.match(text(response), /Contact created successfully![\s\S]+ID: fixture:new$/);
    assert.equal(f.saveCalls, 1);
    assert.equal(f.contacts.length, 1);
    assert.equal(f.contacts[0].container, accountId ?? 'default');
    const read = await local.readContact('fixture:new');
    assert.equal(read.firstName, data.displayName);
    assert.equal(read.organization, 'Fable Works');
    assert.equal(read.jobTitle, 'Tester');
    assert.equal(read.note, 'Fictitious note');
    assert.deepEqual(read.emails, [{ label: 'work', value: data.email }]);
    assert.deepEqual(read.phones, [{ label: 'mobile', value: data.phone }]);
  }
});

test('LOCAL create refuses unavailable accounts and unauthorized notes without a partial write', async () => {
  reset();
  error(await call('create-contact', { firstName: 'Fiction', accountId: 'missing' }), /account|container/i);
  error(await call('create-contact', { firstName: 'Fiction', accountId: '' }), /account|container/i);
  error(await call('create-contact', { firstName: 'Fiction', notes: 'Denied note' }), /note/i);
  assert.equal(f.saveCalls, 0);
  error(await call('create-contact', { firstName: 'Fiction', accountId: 'read-only' }), /account|container/i);
  f.noteAccess = true;
  f.noteRejected = true;
  error(await call('create-contact', { firstName: 'Fiction', notes: 'Rejected note' }), /note/i);
  assert.equal(f.saveCalls, 2);
  assert.deepEqual(f.contacts, []);
});

test('LOCAL read and delete target the created ID and reject missing, ambiguous or failed saves', async () => {
  reset([{ identifier: 'fixture:same-name', givenName: 'Fiction' }]);
  const create = await call('create-contact', { firstName: 'Fiction' });
  assert.equal(create.isError, undefined, text(create));
  const id = text(create).match(/ID: (.+)$/)[1];
  assert.equal((await local.readContact(id)).id, id);
  f.aliases = { 'fixture:linked-alias': 'fixture:same-name' };
  for (const invalid of ['', 'fixture:missing', 'fixture:linked-alias', 'Fiction', 'fixture:missing"\\\n']) {
    error(await call('read-contact', { contactUrl: invalid }), /ID|not found/i);
    error(await call('delete-contact', { contactUrl: invalid }), /ID|not found/i);
  }
  f.contacts.push({ ...f.contacts[1] });
  error(await call('read-contact', { contactUrl: id }), /ambiguous/i);
  error(await call('delete-contact', { contactUrl: id }), /ambiguous/i);
  f.contacts.pop();
  assert.equal(f.saveCalls, 1);
  f.deleteFails = true;
  error(await call('delete-contact', { contactUrl: id }), /delet/i);
  assert.equal(f.contacts.length, 2);
  f.deleteFails = false;
  assert.equal(text(await call('delete-contact', { contactUrl: id })), 'Contact deleted successfully.');
  error(await call('read-contact', { contactUrl: id }), /not found/i);
  assert.deepEqual(f.contacts.map(row => row.identifier), ['fixture:same-name']);
});

test('LOCAL permission errors are visible on all five tools', async () => {
  reset([detail], { auth: 2 });
  for (const [tool, args] of [
    ['list-contacts', {}], ['search-contacts', { query: 'ada' }],
    ['read-contact', { contactUrl: detail.identifier }], ['delete-contact', { contactUrl: detail.identifier }],
    ['create-contact', { firstName: 'Fiction', accountId: 'explicit' }]
  ]) {
    error(await call(tool, args), /Privacy & Security.*Contacts/);
  }
  assert.equal(f.saveCalls, 0);
  assert.equal(f.contacts.length, 1);
});

test('CLOUD create preserves the CardDAV payload even with accountId', async () => {
  reset();
  setMode('cloud');
  const original = cloud.createContact;
  let actual;
  cloud.createContact = async payload => {
    actual = payload;
    return { uid: 'cloud-fixture' };
  };
  try {
    const result = await call('create-contact', {
      firstName: 'Fiction', accountId: 'explicit', title: 'Tester', notes: 'Example'
    });
    assert.match(text(result), /UID: cloud-fixture/);
    assert.deepEqual(actual, {
      displayName: undefined, firstName: 'Fiction', lastName: undefined,
      email: undefined, phone: undefined, organization: undefined,
      jobTitle: 'Tester', title: 'Tester', note: 'Example', notes: 'Example'
    });
    assert.equal(f.saveCalls, 0);
  } finally {
    cloud.createContact = original;
    setMode('local');
  }
});

const updateFixture = {
  ...detail, container: 'explicit',
  phoneNumbers: [...detail.phoneNumbers, labeled('Studio', { stringValue: '+1 (555) 010-0124' })]
};
const updateId = { contactUrl: updateFixture.identifier };
const additions = { email: 'new@example.test', phone: '+1 (555) 010-0125' };

test('LOCAL secondary match exposes every selectable value and label', async () => {
  reset([updateFixture]);
  const result = await call('search-contacts', { query: 'OTHER@EXAMPLE' });
  const [row] = items(result);
  assert.deepEqual(row.emails, [
    { type: 'work', value: 'ada@example.test' }, { type: 'email', value: 'other@example.test' }
  ]);
  assert.deepEqual(row.phones, [
    { type: 'mobile', value: '+1 (555) 010-0123' }, { type: 'Studio', value: '+1 (555) 010-0124' }
  ]);
  for (const { type, value } of [...row.emails, ...row.phones]) {
    assert.ok(text(result).includes(value + ' (' + type + ')'), text(result));
  }
});

test('LOCAL missing phone selector allows only a completely unchanged retry', async () => {
  reset([updateFixture]);
  const retry = { ...updateId, replacePhone: '555-0100', phone: '+1 (555) 010-0124' };
  assert.equal((await call('update-contact', { ...retry, title: detail.jobTitle })).isError, undefined);
  for (const edit of [{ title: '' }, { email: additions.email }]) {
    const result = await call('update-contact', { ...retry, ...edit });
    assert.equal(f.saveCalls, 0);
    assert.deepEqual(f.contacts, [updateFixture]);
    error(result, /phone.*not found/i);
  }
});
const expectedAdditions = {
  emailAddresses: [...updateFixture.emailAddresses, labeled(work, additions.email)],
  phoneNumbers: [...updateFixture.phoneNumbers, labeled(mobile, { stringValue: additions.phone })]
};
const entries = row => ({
  emails: Array.from(row.emailAddresses, ({ label, value }) => ({ label, value })),
  phones: Array.from(row.phoneNumbers, ({ label, value }) => ({ label, value: value.stringValue }))
});

test('update-contact registration has the required schema and annotations', () => {
  reset();
  const matches = contactsTools.filter(tool => tool.name === 'update-contact');
  assert.equal(matches.length, 1, 'expected exactly one update-contact tool');
  assert.equal(contactsTools.length, 9);
  const [tool] = matches;
  assert.match(tool.title, /update.*contact/i);
  assert.deepEqual(tool.annotations, {
    readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true
  });
  const schema = z.object(tool.inputSchema);
  const fields = ['firstName', 'lastName', 'organization', 'title', 'notes', 'email', 'phone', 'replaceEmail', 'replacePhone'];
  assert.deepEqual(Object.keys(tool.inputSchema).sort(), ['contactUrl', ...fields].sort());
  assert.equal(schema.safeParse({ firstName: 'Fiction' }).success, false);
  for (const field of ['contactUrl', ...fields]) {
    assert.equal(schema.safeParse({ ...updateId, [field]: 123 }).success, false, field);
  }
  assert.deepEqual(schema.parse({ ...updateId, firstName: '' }), { ...updateId, firstName: '' });
});

test('update-contact direct client persists both requested additions', async () => {
  reset([updateFixture], { captureLegacy: true });
  const result = await local.updateContact(updateFixture.identifier, additions);
  assert.equal(result.success, true);
  if (f.legacyScript) {
    assert(f.legacyScript.includes('person id "' + updateFixture.identifier + '"'));
    assert.match(f.legacyScript, /return "updated"/);
    assert(!f.legacyScript.includes(additions.email));
    assert(!f.legacyScript.includes(additions.phone));
    assert.doesNotMatch(f.legacyScript, /\b(email|phone)\b/i);
    assert.deepEqual(f.contacts, [updateFixture]);
    assert.equal(f.saveCalls, 0);
  }
  assert.deepEqual(entries(f.contacts[0]), entries(expectedAdditions), 'both requested additions must persist');
  assert.equal(f.legacyScript, undefined);
  assert.equal(f.saveCalls, 1);
});

test('update-contact persists a partial edit and explicit clears on the exact LOCAL record', async () => {
  reset([updateFixture, { ...updateFixture, identifier: 'fixture:neighbour', container: 'default' }]);
  const [before, neighbour] = f.contacts.map(row => ({ ...row }));
  const title = 'Updated "Fiction" \\ \u2028\nTitle';
  const edit = await call('update-contact', { ...updateId, title });
  assert.equal(edit.isError, undefined, text(edit));
  assert.deepEqual(f.contacts, [{ ...before, jobTitle: title }, neighbour]);
  const clear = await call('update-contact', { ...updateId, title: '' });
  assert.equal(clear.isError, undefined, text(clear));
  assert.deepEqual(f.contacts, [{ ...before, jobTitle: '' }, neighbour]);
  f.noteAccess = true;
  const note = await call('update-contact', { ...updateId, notes: '' });
  assert.equal(note.isError, undefined, text(note));
  assert.deepEqual(f.contacts, [{ ...before, jobTitle: '', note: '' }, neighbour]);
  assert.equal(f.saveCalls, 3);
});

test('update-contact appends with default labels and retries without another save', async () => {
  reset([updateFixture]);
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await call('update-contact', { ...updateId, ...additions });
    assert.equal(result.isError, undefined, text(result));
    assert.deepEqual(entries(f.contacts[0]), entries(expectedAdditions));
    assert.equal(f.saveCalls, 1);
  }
});

test('update-contact replaces non-first entries in place and preserves labels on retries', async () => {
  reset([updateFixture]);
  const edits = { ...updateId, ...additions, replaceEmail: 'other@example.test', replacePhone: '+1 (555) 010-0124' };
  const expected = {
    emails: [{ label: work, value: 'ada@example.test' }, { label: '', value: additions.email }],
    phones: [{ label: mobile, value: '+1 (555) 010-0123' }, { label: 'Studio', value: additions.phone }]
  };
  for (const args of [edits, edits, { ...edits, replaceEmail: additions.email, replacePhone: additions.phone }]) {
    const result = await call('update-contact', args);
    assert.equal(result.isError, undefined, text(result));
    assert.deepEqual(entries(f.contacts[0]), expected);
    assert.equal(f.saveCalls, 1);
  }
});

test('update-contact refuses invalid or failed writes without persisting partial edits', async () => {
  reset([updateFixture], { aliases: { 'fixture:alias': updateFixture.identifier } });
  assert.throws(() => call('update-contact', { firstName: 'Fiction' }), z.ZodError);
  for (const [args, pattern] of [
    [{}, /edit/i],
    [{ contactUrl: ' ', firstName: 'Fiction' }, /ID/i],
    [{ contactUrl: 'fixture:missing', firstName: 'Fiction' }, /not found/i],
    [{ contactUrl: 'fixture:alias', firstName: 'Fiction' }, /not found/i],
    [{ email: ' ' }, /email/i], [{ phone: '' }, /phone/i],
    [{ email: additions.email, replaceEmail: ' ' }, /replaceEmail/i],
    [{ phone: additions.phone, replacePhone: '' }, /replacePhone/i],
    [{ replaceEmail: 'other@example.test', title: 'Fiction' }, /email/i],
    [{ replacePhone: '+1 (555) 010-0124', title: 'Fiction' }, /phone/i],
    [{ ...additions, replacePhone: '555-0100' }, /phone.*not found/i],
    [{ email: 'ada@example.test', replaceEmail: 'other@example.test' }, /email.*duplicate/i],
    [{ phone: '+1 (555) 010-0123', replacePhone: '+1 (555) 010-0124' }, /phone.*duplicate/i],
    [{ notes: '', title: 'Fiction' }, /note.*authorized/i]
  ]) {
    error(await call('update-contact', { ...updateId, ...args }), pattern);
    assert.equal(f.saveCalls, 0);
    assert.deepEqual(f.contacts, [updateFixture]);
  }

  f.noteAccess = true;
  f.noteRejected = true;
  error(await call('update-contact', { ...updateId, notes: 'Rejected', title: 'Fiction' }), /note.*authorized/i);
  f.contacts.push({ ...updateFixture });
  error(await call('update-contact', { ...updateId, firstName: 'Fiction' }), /ambiguous/i);
  assert.deepEqual(f.contacts, [updateFixture, updateFixture]);
  f.contacts.pop();

  const duplicate = {
    ...updateFixture, emailAddresses: [...updateFixture.emailAddresses, labeled('Private', 'other@example.test')]
  };
  f.contacts[0] = duplicate;
  error(await call('update-contact', {
    ...updateId, ...additions, replaceEmail: 'other@example.test'
  }), /email.*ambiguous/i);
  assert.equal(f.saveCalls, 0);
  assert.deepEqual(f.contacts, [duplicate]);

  f.contacts[0] = { ...updateFixture };
  f.updateFails = true;
  error(await call('update-contact', { ...updateId, ...additions, firstName: 'Fiction' }), /save/i);
  assert.equal(f.saveCalls, 1);
  assert.deepEqual(f.contacts, [updateFixture]);
});

// Exact reproduction from dlaporte, MrGo2/icloud-mcp#45.
const card = require('./contacts-45.json').join('\r\n');
const { mergeVCard } = require('../contacts/vcard');
test('CLOUD reads grouped values, folded text and extended properties (#45)', async t => {
  const contact = cloud.parseVCard(card);
  assert.deepEqual(contact.emails.map(e => e.type), ['home', 'work']);
  assert.deepEqual(contact.emails[0].types, ['internet', 'home', 'pref']);
  assert.deepEqual(contact.phones.map(p => p.type), ['cell', 'school']);
  assert.equal(contact.phones[1].value, '+34 600 000 002');
  assert.equal(contact.addresses[0].city, 'Madrid');
  assert.equal(contact.birthday, '1980-02-03');
  assert.equal(contact.dates[0].label, 'Anniversary');
  assert.equal(contact.relatedNames[0].label, 'Spouse');
  assert.equal(contact.urls[0].value, 'https://example.invalid/pat');
  assert.equal(contact.department, 'Research');
  assert.equal(contact.nickname, 'Patty');
  assert.deepEqual([contact.prefix, contact.middleName, contact.suffix], ['Dr.', 'Q.', 'Jr.']);
  assert.match(contact.notes, /the card, like this\.$/);
  setMode('cloud');
  try {
    t.mock.method(cloud, 'getContact', () => contact);
    t.mock.method(cloud, 'listContacts', () => [contact]);
    t.mock.method(cloud, 'searchContacts', () => [contact]);
    const read = await call('read-contact', { contactUrl: contact.urls[0].value });
    assert.match(read.content[0].text, /Madrid/);
    for (const name of ['list-contacts', 'search-contacts']) {
      const result = await call(name, { query: contact.emails[1].value });
      assert.deepEqual(result.structuredContent.items, [contact]);
      assert.match(result.content[0].text, /pat.work@example.invalid/);
    }
  } finally {
    setMode('local');
  }
});

test('experimental CLOUD update preserves the entire #45 card except requested edits and sends If-Match', async t => {
  const { DAVClient } = require('tsdav');
  const { updateCard } = require('../contacts/update-card');
  const { createHash } = require('node:crypto');
  const contactUrl = cloud.parseVCard(card).urls[0].value;
  const client = new DAVClient({ serverUrl: contactUrl, credentials: {}, defaultAccountType: 'carddav', fetch: (...args) => globalThis.fetch(...args) });
  t.mock.method(client, 'fetchAddressBooks', async () => [{ url: new URL('.', contactUrl).href }]);
  t.mock.method(cloud, 'updateContact', (url, edits) => updateCard(client, url, edits));
  let current = card;
  const strong = '"' + createHash('sha256').update(card).digest('hex') + '"';
  let etag = strong;
  let status = 204;
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, contactUrl);
    assert.equal(options.redirect, 'error');
    if (options.method === 'GET') return new Response(current, { headers: etag ? { etag } : {} });
    assert.equal(options.method, 'PUT');
    assert.equal(new Headers(options.headers).get('if-match'), strong);
    writes.push(options.body);
    if (status === 204) current = options.body;
    return new Response(null, { status });
  });
  reset();
  setMode('cloud');
  try {
    const args = { contactUrl, ...additions, replaceEmail: 'pat.work@example.invalid',
      replacePhone: '+34 600 000 002', organization: 'Research' };
    for (etag of [undefined, 'W/' + strong, '*']) {
      error(await call('update-contact', args), /strong CardDAV ETag/);
    }
    assert.equal(writes.length, 0);
    etag = strong;
    const retry = { contactUrl, email: 'pat.work@example.invalid', replaceEmail: 'other@example.test' };
    assert.equal((await call('update-contact', { ...retry, title: 'Engineer' })).isError, undefined);
    for (const edit of [{ title: '' }, { phone: additions.phone }]) {
      const result = await call('update-contact', { ...retry, ...edit });
      assert.equal(writes.length, 0);
      assert.equal(current, card);
      error(result, /missing email/i);
    }
    status = 412;
    error(await call('update-contact', args), /changed on the server/);
    assert.equal(writes.length, 1);
    assert.equal(current, card);
    status = 204;
    for (let i = 0; i < 2; i++) {
      const result = await call('update-contact', args);
      assert.equal(result.isError, undefined, text(result));
    }
    assert.equal(writes.length, 2);
    assert.equal(current, card.replace('pat.work@example.invalid', additions.email)
      .replace('+34 600 000 002', additions.phone).replace('ORG:Example Corp;', 'ORG:Research;'));
    assert.equal(f.jxaCalls, 0);
  } finally {
    setMode('local');
  }
});

test('CLOUD appends once and preserves every other physical line including vendor fields (#37, #45)', () => {
  const edits = { ...additions, firstName: detail.givenName, title: '' };
  const expected = card.replace('N:Example;Pat;', 'N:Example;Ada;')
    .replace('TITLE:Engineer', 'TITLE:')
    .replace('END:VCARD', 'EMAIL;TYPE=WORK:' + additions.email + '\r\nTEL;TYPE=CELL:' + additions.phone + '\r\nEND:VCARD');
  const merged = mergeVCard(card, edits);
  assert.equal(merged, expected);
  assert.equal(mergeVCard(merged, edits), expected);
  assert.throws(() => mergeVCard(card, { ...edits, replaceEmail: 'other@example.test' }), /Missing email/);
  assert.throws(() => mergeVCard(card, { email: 'pat@example.invalid', replaceEmail: 'pat.work@example.invalid' }), /Duplicate email/);
});

// PR #51, discussion 4934491758, using the grouped School entry from #45.
const card4 = card.replace('VERSION:3.0', 'VERSION:4.0');
const school = 'item2.TEL:+34 600 000 002';
const uriSchool = 'item2.TEL;TYPE=voice;VaLuE="UrI":tel:+15550101';
const uriCard = card4.replace(school, uriSchool);
const replacePhone = 'tel:+15550101';

for (const phone of ['+15550102', 'tel:+15550102;ext=42']) {
  test('CLOUD preserves TEL URI syntax, group and label for ' + phone, () => {
    const edits = { replacePhone, phone };
    const uri = phone.startsWith('tel:') ? phone : 'tel:' + phone;
    for (const original of [uriCard, card.replace(school, 'TEL;VALUE=uri:' + replacePhone)]) {
      const updated = mergeVCard(original, edits);
      assert.equal(updated, original.replace(replacePhone, uri));
      assert.equal(mergeVCard(updated, edits), updated);
      assert.throws(() => mergeVCard(updated, { ...edits, title: '' }), /Missing phone/);
    }
    const entry = cloud.parseVCard(mergeVCard(uriCard, edits)).phones[1];
    assert.equal(entry.label, 'School');
    assert.equal(entry.value, uri);
    assert.deepEqual(entry.types, ['voice']);
  });
}

test('CLOUD keeps exact TEL selectors and checks URI duplicates after serialization', () => {
  const other = uriCard.replace('END:VCARD', 'TEL;VALUE=uri:tel:+15550102\r\nEND:VCARD');
  assert.throws(() => mergeVCard(other, { replacePhone, phone: '+15550102' }), /Duplicate phone/);
  assert.throws(() => mergeVCard(uriCard, { replacePhone: '+15550101', phone: '+15550102' }), /Missing phone/);
  assert.equal(mergeVCard(uriCard, { phone: '+15550101' }), uriCard);
  assert.equal(mergeVCard(uriCard, { title: '' }), uriCard.replace('TITLE:Engineer', 'TITLE:'));
});

test('CLOUD appends tel URIs only as URI values on vCard 4 and preserves text escaping', () => {
  const phone = 'tel:+15550102;ext=42';
  const updated = mergeVCard(card4, { phone });
  assert.equal(updated, card4.replace('END:VCARD', 'TEL;TYPE=CELL;VALUE=uri:' + phone + '\r\nEND:VCARD'));
  assert.equal(mergeVCard(updated, { phone }), updated);
  for (const original of [card, card4.replace('item2.TEL:', 'item2.TEL;VALUE="TEXT":')]) {
    const text = mergeVCard(original, { replacePhone: '+34 600 000 002', phone: '+15550102;ext=42' });
    assert.equal(text, original.replace('+34 600 000 002', '+15550102\\;ext=42'));
  }
});

function mockCardDAV(t) {
  const { updateCard } = require('../contacts/update-card');
  const url = cloud.parseVCard(card).urls[0].value;
  let current;
  const puts = [];
  const client = {
    fetchAddressBooks: async () => [{ url: new URL('.', url).href }],
    updateVCard: async ({ vCard }) => {
      puts.push(vCard.data);
      current = vCard.data;
      return { ok: true };
    }
  };
  t.mock.method(globalThis, 'fetch', async () => new Response(current, { headers: { etag: '"strong"' } }));
  return {
    puts,
    set card(value) { current = value; },
    get card() { return current; },
    update: edits => updateCard(client, url, edits)
  };
}

for (const [version, original] of [['3.0', card], ['4.0', card4]]) {
  test(`CLOUD vCard ${version} compares escaped and literal TEL extensions before PUT (#51)`, async t => {
    const dav = mockCardDAV(t);
    const phone = '+15550102;ext=42';
    const written = mergeVCard(original, { phone });
    const escaped = '+15550102\\;ext=42';
    assert.ok(written.includes('TEL;TYPE=CELL:' + escaped));
    for (const text of [written, written.replace(escaped, phone)]) {
      for (const selector of [{}, { replacePhone }]) {
        const before = selector.replacePhone ? text.replace(school, uriSchool) : text;
        dav.card = before;
        for (const fields of [{ title: '' }, {}]) {
          await assert.rejects(dav.update({ ...selector, phone: 'tel:' + phone, ...fields }), /Duplicate phone|TEL URI/);
          assert.equal(dav.card, before);
          assert.equal(dav.puts.length, 0);
        }
      }
    }
    const grouped = original.replace(school, 'item2.TEL;VALUE="TEXT":' + escaped);
    dav.card = grouped;
    await assert.rejects(dav.update({ phone: 'tel:' + phone, title: '' }), /Duplicate phone|TEL URI/);
    assert.equal(dav.card, grouped);
    assert.equal(dav.puts.length, 0);
  });

  test(`CLOUD vCard ${version} distinguishes extensions and keeps exact TEL selectors on retry (#51)`, async t => {
    const dav = mockCardDAV(t);
    const phone = '+15550102;ext=42';
    const other = '+15550102;ext=43';
    const typed = original.replace(school, uriSchool.replace(replacePhone, 'tel:' + phone));
    dav.card = typed;
    await dav.update({ phone });
    await assert.rejects(dav.update({ replacePhone: phone, phone: other, title: '' }), /Missing phone/);
    await assert.rejects(dav.update({ replacePhone: '+34 600 000 001', phone, title: '' }), /Duplicate phone/);
    assert.equal(dav.card, typed);
    assert.equal(dav.puts.length, 0);
    const both = mergeVCard(typed, { phone: other });
    assert.ok(both.includes('TEL;TYPE=CELL:+15550102\\;ext=43'));
    dav.card = both;
    const edit = { replacePhone: 'tel:' + phone, phone: 'tel:+15550102;ext=44' };
    await dav.update(edit);
    await dav.update(edit);
    assert.deepEqual(dav.puts, [both.replace('tel:' + phone, edit.phone)]);
    assert.equal(cloud.parseVCard(dav.card).phones[1].label, 'School');
  });

  test(`CLOUD vCard ${version} rejects URI conflicts with text before PUT (#51)`, async t => {
    const dav = mockCardDAV(t);
    dav.card = original;
    await dav.update({ phone: '+15550102' });
    const before = dav.card;
    assert.ok(before.includes('TEL;TYPE=CELL:+15550102'));
    assert.ok(before.includes('TITLE:Engineer'));
    for (const selector of [{}, { replacePhone: '+15550102' }, { replacePhone }]) {
      for (const fields of [{ title: '' }, {}]) {
        await assert.rejects(dav.update({ phone: 'tel:+15550102', ...selector, ...fields }), /TEL|URI|Duplicate phone/i);
        assert.deepEqual(dav.puts, [before]);
        assert.equal(dav.card, before);
      }
    }
    await dav.update({ phone: '+15550102', title: '' });
    assert.equal(dav.card, before.replace('TITLE:Engineer', 'TITLE:'));
  });

  test(`CLOUD vCard ${version} retries require a real URI destination (#51)`, async t => {
    const dav = mockCardDAV(t);
    const phone = 'tel:+15550102';
    const typed = original.replace(school, uriSchool.replace(replacePhone, phone));
    for (const header of ['VALUE=text', 'VALUE=uri;VALUE=text']) {
      dav.card = typed.replace('VaLuE="UrI"', header);
      await assert.rejects(dav.update({ phone, title: '' }), /TEL|URI|Duplicate phone/i);
      await assert.rejects(dav.update({ phone, replacePhone: phone, title: '' }), /TEL|URI/i);
    }
    dav.card = typed;
    await dav.update({ phone });
    await dav.update({ phone, replacePhone });
    await dav.update({ phone: '+15550102', replacePhone });
    await assert.rejects(dav.update({ phone, replacePhone, title: '' }), /Missing phone/);
    await assert.rejects(dav.update({ phone, replacePhone: '+34 600 000 001', title: '' }), /TEL/);
    assert.deepEqual(dav.puts, []);
    assert.equal(dav.card, typed);
    await dav.update({ phone, replacePhone: phone, title: '' });
    await dav.update({ phone, title: '' });
    assert.deepEqual(dav.puts, [typed.replace('TITLE:Engineer', 'TITLE:')]);
  });
}

test('CLOUD unsupported TEL edits abort all changes before PUT and valid retries write once', async t => {
  const dav = mockCardDAV(t);
  for (const [original, edit] of [
    [card, { phone: 'tel:+15550102;ext=42' }],
    [card4, { replacePhone: '+34 600 000 002', phone: 'tel:+15550102;ext=42' }],
    [uriCard, { replacePhone, phone: 'tel:+15550102;ext=' }],
    [uriCard, { replacePhone, phone: 'tel:+15550102\r\nTITLE:Other' }],
    [uriCard, { replacePhone, phone: '555 0102' }],
    [uriCard, { replacePhone, phone: 'sip:15550102@example.invalid' }],
    [uriCard.replace('VaLuE="UrI"', 'VALUE=uri;VALUE=text'), { replacePhone, phone: '+15550102' }]
  ]) {
    dav.card = original;
    await assert.rejects(dav.update({ title: '', ...edit }), /TEL|URI/i);
    assert.equal(dav.puts.length, 0);
  }
  dav.card = uriCard.replace('TITLE:Engineer', 'TITLE:Example Corp;Research');
  const edit = { replacePhone, phone: '+15550102', title: '' };
  await dav.update(edit);
  await dav.update(edit);
  assert.deepEqual(dav.puts, [uriCard.replace('TITLE:Engineer', 'TITLE:').replace(replacePhone, 'tel:+15550102')]);
});

test('CLOUD replaces and clears entire TITLE and NOTE while preserving N and ORG components', () => {
  const original = card4.replace('TITLE:Engineer', 'TITLE:Example Corp;Research')
    .replace(/NOTE:[^\r]+(?:\r\n [^\r]+)*/, 'NOTE:Example Corp;Research');
  for (const value of ['', 'Engineer']) {
    const edits = { title: value, notes: value, organization: 'Research', firstName: 'Ada' };
    const expected = original.replace('TITLE:Example Corp;Research', 'TITLE:' + value)
      .replace('NOTE:Example Corp;Research', 'NOTE:' + value)
      .replace('ORG:Example Corp;', 'ORG:Research;').replace('N:Example;Pat;', 'N:Example;Ada;');
    assert.equal(mergeVCard(original, edits), expected);
    assert.equal(mergeVCard(expected, edits), expected);
  }
});

async function offlineCardClient(t, transport) {
  reset();
  const { DAVClient } = require('tsdav');
  const config = require('../config');
  const { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD } = config;
  const url = cloud.parseVCard(card).urls[0].value;
  const book = { url: new URL('.', url).href };
  cloud.clearClient();
  t.after(() => {
    cloud.clearClient();
    Object.assign(config, { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD });
  });
  Object.assign(config, { ICLOUD_EMAIL: 'offline@example.invalid', ICLOUD_APP_PASSWORD: 'offline' });
  t.mock.method(DAVClient.prototype, 'login', async () => {});
  t.mock.method(globalThis, 'fetch', transport);
  const client = await cloud.getClient();
  // tsdav snapshots fetch at import time, before the global mock is installed.
  client.fetchOverride = transport;
  return { client, url, book };
}

test('CLOUD contact operations require membership in a current address book', async t => {
  const { client, url, book } = await offlineCardClient(t, async () => assert.fail('Unexpected network request'));
  let books = [];
  t.mock.method(client, 'fetchAddressBooks', async () => books);
  const read = t.mock.method(client, 'fetchVCards', async () => [{ url, data: card }]);
  const remove = t.mock.method(client, 'deleteVCard', async () => ({ ok: true }));
  for (const operation of [cloud.getContact, cloud.deleteContact, cloud.updateContact]) {
    await assert.rejects(operation(url), /discovered address book/);
  }
  assert.equal(read.mock.callCount(), 0);
  assert.equal(remove.mock.callCount(), 0);
  books = [book];
  await assert.rejects(cloud.getContact(book.url), /discovered address book/);
  await assert.rejects(cloud.deleteContact(book.url), /discovered address book/);
  assert.deepEqual(await cloud.getContact(url), cloud.parseVCard(card, url));
  const request = read.mock.calls[0].arguments[0];
  assert.equal(request.addressBook.url, book.url);
  assert.deepEqual(request.objectUrls, [url]);
  assert.equal(request.fetchOptions.redirect, 'error');
  assert.equal(remove.mock.callCount(), 0);
});

test('#55 CLOUD delete requires a fresh strong ETag and propagates CardDAV failures', async t => {
  const strong = '"' + require('node:crypto').createHash('sha256').update(card).digest('hex') + '"';
  let etag = strong;
  let getStatus = 200;
  let deleteStatus = 204;
  const methods = [];
  const { client, url, book } = await offlineCardClient(t, async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.redirect, 'error');
    methods.push(options.method);
    if (options.method === 'GET') {
      return new Response(card, { status: getStatus, headers: etag ? { etag } : {} });
    }
    assert.equal(options.method, 'DELETE');
    assert.equal(new Headers(options.headers).get('if-match'), strong);
    return new Response(null, { status: deleteStatus });
  });
  t.mock.method(client, 'fetchAddressBooks', async () => [book]);

  assert.deepEqual(await cloud.deleteContact(url), { success: true });
  assert.deepEqual(methods.splice(0), ['GET', 'DELETE']);
  for (etag of [undefined, 'W/' + strong, '*']) {
    await assert.rejects(cloud.deleteContact(url), /strong CardDAV ETag/);
    assert.deepEqual(methods.splice(0), ['GET']);
  }
  etag = strong;
  getStatus = 404;
  await assert.rejects(cloud.deleteContact(url), /CardDAV GET failed: 404/);
  assert.deepEqual(methods.splice(0), ['GET']);
  getStatus = 200;
  for (deleteStatus of [403, 404, 409, 412, 500]) {
    const expected = deleteStatus === 412 ? /Contact changed/ : new RegExp('CardDAV DELETE failed: ' + deleteStatus);
    await assert.rejects(cloud.deleteContact(url), expected);
    assert.deepEqual(methods.splice(0), ['GET', 'DELETE']);
  }
});

function extendedFields() {
  const c = cloud.parseVCard(card);
  const entries = values => values.map(({ label, type, value }) => ({ label: label || type, value }));
  return {
    displayName: c.displayName, firstName: c.firstName, lastName: c.lastName, prefix: c.prefix,
    middleName: c.middleName, suffix: c.suffix, nickname: c.nickname,
    organization: c.organization, department: c.department, title: c.title,
    birthday: c.birthday, anniversary: c.dates[0].value,
    emails: entries(c.emails), phones: entries(c.phones), urls: entries(c.urls),
    relatedNames: entries(c.relatedNames),
    addresses: c.addresses.map(({ type, street, city, zip, country }) => ({ label: type, street, city, zip, country }))
  };
}

test('#63 LOCAL creates and reads the extended #45 fields and filters before paging', async () => {
  reset([detail]);
  const data = extendedFields();
  const created = await call('create-contact', data);
  assert.equal(created.isError, undefined, text(created));
  assert.equal(f.saveCalls, 1);
  const id = f.contacts.at(-1).identifier;
  const row = await local.readContact(id);
  for (const key of ['prefix', 'middleName', 'suffix', 'nickname', 'department', 'emails', 'phones', 'urls', 'relatedNames']) {
    assert.deepEqual(row[key], data[key], key);
  }
  assert.equal(row.dates[0].value, data.anniversary);
  assert.equal(row.addresses[0].city, data.addresses[0].city);
  const read = text(await call('read-contact', { contactUrl: id }));
  for (const value of [data.nickname, data.anniversary, data.urls[0].value, data.relatedNames[0].value]) {
    assert(read.includes(value));
  }
  const filters = { count: 1, birthdayFrom: '02-01', birthdayTo: '02-29' };
  const page = (await call('list-contacts', filters)).structuredContent;
  assert.equal(page.totalAvailable, 2);
  assert.equal(page.nextOffset, 1);
  assert.equal(page.items[0].birthday, '1992-02-29');
  const next = await call('list-contacts', { ...filters, offset: page.nextOffset });
  assert.equal(items(next)[0].birthday, data.birthday);
  assert.equal(next.structuredContent.hasMore, false);
  assert.equal(items(await call('list-contacts', { birthdayFrom: '12-01', birthdayTo: data.birthday, count: 1 }))[0].uid, id);
  assert.equal(items(await call('list-contacts', { birthdayFrom: '03-01' })).length, 0);
  assert.throws(() => call('list-contacts', { birthdayTo: '02-30' }));
  assert.throws(() => call('create-contact', { ...data, birthday: '1992-02-30' }));
  assert.equal(f.saveCalls, 1);
});

const photoData = require('node:fs').readFileSync(require.resolve('../assets/demo.gif')).toString('base64');

test('#63 get-photo reads LOCAL image data on demand and keeps it out of lists', async () => {
  const args = { contactUrl: detail.identifier };
  reset([detail]);
  assert.match(text(await call('get-photo', args)), /no photo/);
  const tool = contactsTools.find(t => t.name === 'get-photo');
  assert.equal(tool.annotations.readOnlyHint, true);
  let reads = 0;
  f.contacts[0].imageData = {
    isNil: () => false, length: Buffer.byteLength(photoData, 'base64'),
    base64EncodedStringWithOptions: () => { reads++; return photoData; }
  };
  await call('list-contacts', {});
  await call('read-contact', args);
  assert.equal(reads, 0);
  const result = await call('get-photo', args);
  assert.deepEqual(result.content, [{ type: 'image', data: photoData, mimeType: 'image/gif' }]);
  assert.equal(reads, 1);
  assert.equal(f.saveCalls, 0);
});

test('#63 CLOUD round trips #45 fields, filters birthdays and retrieves embedded photos only', async t => {
  reset();
  setMode('cloud');
  const config = require('../config');
  const data = extendedFields();
  const contactUrl = data.urls[0].value;
  const email = config.ICLOUD_EMAIL;
  const password = config.ICLOUD_APP_PASSWORD;
  config.ICLOUD_EMAIL = data.emails[0].value;
  config.ICLOUD_APP_PASSWORD = 'offline';
  t.after(() => {
    config.ICLOUD_EMAIL = email;
    config.ICLOUD_APP_PASSWORD = password;
    cloud.clearClient();
    setMode('local');
  });
  const { DAVClient } = require('tsdav');
  t.mock.method(DAVClient.prototype, 'login', async () => {});
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request'); });
  const client = await cloud.getClient();
  let stored;
  t.mock.method(client, 'fetchAddressBooks', async () => [{ url: new URL('.', contactUrl).href }]);
  t.mock.method(client, 'createVCard', async ({ vCardString }) => {
    stored = vCardString;
    return { ok: true, url: contactUrl };
  });
  t.mock.method(client, 'fetchVCards', async ({ objectUrls }) => {
    if (objectUrls) assert.deepEqual(objectUrls, [contactUrl]);
    return [{ url: contactUrl, data: stored }];
  });
  const created = await call('create-contact', { ...data, notes: cloud.parseVCard(card).notes });
  assert.equal(created.isError, undefined, text(created));
  const read = await cloud.getContact(contactUrl);
  for (const key of ['prefix', 'middleName', 'suffix', 'nickname', 'department', 'birthday']) {
    assert.equal(read[key], data[key]);
  }
  for (const key of ['phones', 'emails', 'urls', 'relatedNames']) {
    assert.deepEqual(read[key].map(({ value, label }) => ({ value, label })), data[key]);
  }
  assert.equal(read.notes, cloud.parseVCard(card).notes);
  assert.equal(read.dates[0].value, data.anniversary);
  assert.equal(read.dates[0].label, 'Anniversary');
  assert.equal(read.addresses[0].zip, data.addresses[0].zip);
  assert(stored.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
  assert.equal(items(await call('list-contacts', { birthdayFrom: '03-01' })).length, 0);
  stored = stored.replace(data.birthday, '--02-03');
  const page = await call('list-contacts', { birthdayFrom: '02-03', birthdayTo: '02-03', offset: 0 });
  assert.equal(items(page)[0].birthday, '--02-03');
  assert.equal(page.structuredContent.totalAvailable, 1);
  assert.match(text(await call('get-photo', { contactUrl })), /no photo/);
  const withPhoto = value => card.replace('END:VCARD', value + '\r\nEND:VCARD');
  stored = withPhoto('PHOTO;ENCODING=b:' + photoData.slice(0, 40) + '\r\n ' + photoData.slice(40));
  assert.deepEqual(cloud.parseVCard(stored), cloud.parseVCard(card));
  const image = await call('get-photo', { contactUrl });
  assert.deepEqual(image.content, [{ type: 'image', data: photoData, mimeType: 'image/gif' }]);
  stored = withPhoto('PHOTO:data:image/gif;base64,' + photoData);
  assert.deepEqual((await call('get-photo', { contactUrl })).content, image.content);
  stored = withPhoto('PHOTO;VALUE=uri:' + contactUrl);
  error(await call('get-photo', { contactUrl }), /not embedded/);
  assert.equal(f.saveCalls, 0);
});
