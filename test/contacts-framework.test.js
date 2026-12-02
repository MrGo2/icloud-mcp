// Execute the generated JXA against a synthetic store and a failing Contacts.app.
const assert = require('node:assert/strict');
const { test, afterEach } = require('node:test');
const vm = require('node:vm');
const { z } = require('zod');
const executor = require('../utils/applescript');
const cloud = require('../contacts/carddav-client');
const { setMode } = require('../mode');

const nsArray = items => ({ isNil: () => false, count: items.length, objectAtIndex: index => items[index] });
const labeled = (label, value) => ({ label, value });
const keys = {
  Identifier: 'identifier', GivenName: 'givenName', FamilyName: 'familyName',
  OrganizationName: 'organizationName', JobTitle: 'jobTitle', EmailAddresses: 'emailAddresses',
  PhoneNumbers: 'phoneNumbers', DepartmentName: 'departmentName', PostalAddresses: 'postalAddresses',
  Birthday: 'birthday', Note: 'note'
};
const work = '_$!<Work>!$_';
const mobile = '_$!<Mobile>!$_';
const detail = {
  identifier: 'fixture:read', givenName: 'Ada', familyName: 'Fixture',
  organizationName: 'Fable Works', jobTitle: 'Tester', departmentName: 'Quality',
  emailAddresses: [labeled(work, 'ada@example.test'), labeled('', 'other@example.test')],
  phoneNumbers: [labeled(mobile, { stringValue: '+1 (555) 010-0123' })],
  postalAddresses: [labeled('Studio', { street: '1 Fixture Lane', city: 'Test City', state: 'TS', postalCode: '00000', country: 'Testland' })],
  birthday: { isNil: () => false, ms: Date.UTC(1992, 1, 29) }, note: 'Fictitious note'
};

let f;
function reset(rows = [], overrides = {}) {
  f = {
    contacts: rows.map(row => ({ container: 'default', ...row })),
    appCalls: 0, saveCalls: 0, auth: 3, noteAccess: false, ...overrides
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
      for (const row of f.contacts) {
        if (req.predicate && !req.predicate.some(id => (f.aliases?.[id] ?? id) === row.identifier)) continue;
        const defaults = {
          givenName: '', familyName: '', organizationName: '', jobTitle: '', departmentName: '',
          emailAddresses: [], phoneNumbers: [], postalAddresses: [], birthday: undefined, note: ''
        };
        const target = { ...defaults, ...row };
        callback(new Proxy(target, {
          get(object, key) {
            if (key === 'mutableCopy') return object;
            if (key === 'isKeyAvailable') return name => req.keys.includes(name);
            const required = key === 'emailAddresses' || key === 'phoneNumbers' || key === 'postalAddresses';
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
        deleteContact(contact) { this.deleted = contact; }
      };
    } } },
    CNLabeledValue: {
      labeledValueWithLabelValue: labeled,
      localizedStringForLabel: label => ({ [work]: 'work', [mobile]: 'mobile' })[label] || label
    },
    CNLabelWork: work,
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
executor.runAppleScript = async () => timeoutFromContactsApp();
executor.runJXA = async script => vm.runInNewContext(script, {
  ObjC: { import: () => {}, unwrap: value => value },
  $: fakeBridge(), Application: timeoutFromContactsApp
});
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
    emails: [{ value: 'ada@example.test', type: 'work' }],
    phones: [{ value: '+1 (555) 010-0123', type: 'mobile' }],
    organization: 'Fable Works', title: 'Tester', notes: undefined, url: 'fixture:read', uid: 'fixture:read'
  });
  assert.equal(items(await call('list-contacts', { count: 1 })).length, 1);
  assert.equal(items(await call('list-contacts', { count: 50 })).length, 50);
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
