/**
 * Local Contacts Client
 * Uses the macOS Contacts framework for the registered LOCAL tools
 */

const { runJXA } = require('../utils/applescript');
const { matchesBirthday } = require('./contact-fields');
const { maxPhotoBytes } = require('./photo');

// Fetch individual records so a destructive operation never targets a linked aggregate.
const FRAMEWORK_CONTACTS = `
  ObjC.import('Contacts');
  ObjC.import('Foundation');
  const store = $.CNContactStore.alloc.init;
  const str = value => ObjC.unwrap(value) || '';
  const present = value => value && !value.isNil();
  const idKey = $.CNContactIdentifierKey;
  const fullName = $.CNContactFormatterStyleFullName;
  const unauthorizedKeys = Number($.CNErrorCodeUnauthorizedKeys);
  const summaryKeys = [
    idKey, $.CNContactFormatter.descriptorForRequiredKeysForStyle(fullName),
    $.CNContactGivenNameKey, $.CNContactFamilyNameKey, $.CNContactOrganizationNameKey,
    $.CNContactJobTitleKey, $.CNContactEmailAddressesKey, $.CNContactPhoneNumbersKey
  ];

  function fail(error, operation) {
    const code = present(error) && str(error.domain) === str($.CNErrorDomain) ? Number(error.code) : 0;
    if (code === Number($.CNErrorCodeAuthorizationDenied)) {
      throw new Error('Contacts access denied. Grant the server host app access in System Settings > Privacy & Security > Contacts.');
    }
    if (code === unauthorizedKeys) {
      const denied = new Error('Access to the contact note field is not authorized.');
      denied.code = code;
      throw denied;
    }
    throw new Error(operation + ' (' + (code ? 'Contacts error ' + code : 'no Contacts error detail') + ').');
  }

  function canAccessNotes() {
    ObjC.import('Security');
    const task = $.SecTaskCreateFromSelf($());
    return ObjC.unwrap($.SecTaskCopyValueForEntitlement(
      task, $('com.apple.developer.contacts.notes'), $()
    )) === true;
  }

  function eachContact(keys, predicate, visit) {
    const request = $.CNContactFetchRequest.alloc.initWithKeysToFetch($(keys));
    request.unifyResults = false;
    if (predicate) request.predicate = predicate;
    const error = $();
    const ok = store.enumerateContactsWithFetchRequestErrorUsingBlock(
      request, error, (contact, stop) => { if (visit(contact)) stop[0] = true; }
    );
    if (!ok) fail(error, 'Could not fetch contacts');
  }

  function exactContact(id, keys) {
    if (!id) throw new Error('Contact ID is required.');
    let match;
    let ambiguous = false;
    const predicate = $.CNContact.predicateForContactsWithIdentifiers($([id]));
    eachContact(keys, predicate, contact => {
      if (str(contact.identifier) !== id) return false;
      if (match) {
        ambiguous = true;
        return true;
      }
      match = contact;
      return false;
    });
    if (ambiguous) throw new Error('Contact ID is ambiguous.');
    if (!match) throw new Error('Contact ID not found.');
    return match;
  }

  function map(list, fn) {
    const result = [];
    for (let i = 0; i < list.count; i++) result.push(fn(list.objectAtIndex(i)));
    return result;
  }

  function fields(contact) {
    return {
      id: str(contact.identifier),
      name: str($.CNContactFormatter.stringFromContactStyle(contact, fullName)),
      firstName: str(contact.givenName),
      lastName: str(contact.familyName),
      organization: str(contact.organizationName),
      jobTitle: str(contact.jobTitle)
    };
  }

  function label(item, fallback) {
    return str(item.label) ? str($.CNLabeledValue.localizedStringForLabel(item.label)) || fallback : fallback;
  }

  ${matchesBirthday.toString()}

  function civilDate(parts) {
    if (!present(parts)) return null;
    const year = Number(parts.year);
    const monthDay = String(parts.month).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
    return (year > 0 && year < 10000 ? String(year).padStart(4, '0') + '-' : '--') + monthDay;
  }

  function summaries(count, query, offset, range) {
    let total = 0;
    const rows = [];
    const lower = query === undefined ? '' : query.toLowerCase();
    const digits = query === undefined ? '' : query.replace(/[^0-9]/g, '');
    const keys = range ? [...summaryKeys, $.CNContactBirthdayKey] : summaryKeys;
    eachContact(keys, null, contact => {
      const birthday = range && civilDate(contact.birthday);
      if (!matchesBirthday(birthday, range)) return false;
      const row = fields(contact);
      if (birthday) row.birthday = birthday;
      const emails = map(contact.emailAddresses, item => str(item.value));
      const phones = map(contact.phoneNumbers, item => str(item.value.stringValue));
      if (query === undefined ||
          [row.name, row.organization, ...emails].some(value => value.toLowerCase().includes(lower)) ||
          phones.some(value => value.includes(query) ||
            (digits.length >= 6 && value.replace(/[^0-9]/g, '').includes(digits)))) {
        total++;
        if (offset !== undefined && (total <= offset || rows.length >= count)) return false;
        // Localize labels only for the contacts that will be returned.
        rows.push({
          ...row,
          emails: emails.map((value, i) => ({ value, type: label(contact.emailAddresses.objectAtIndex(i), 'email') })),
          phones: phones.map((value, i) => ({ value, type: label(contact.phoneNumbers.objectAtIndex(i), 'phone') }))
        });
      }
      return offset === undefined && rows.length >= count;
    });
    return offset === undefined ? rows : { items: rows, total };
  }

  function details(id) {
    const keys = [...summaryKeys, $.CNContactDepartmentNameKey, $.CNContactBirthdayKey, $.CNContactPostalAddressesKey,
      $.CNContactNamePrefixKey, $.CNContactMiddleNameKey, $.CNContactNameSuffixKey, $.CNContactNicknameKey,
      $.CNContactUrlAddressesKey, $.CNContactDatesKey, $.CNContactRelationsKey];
    const notesAllowed = canAccessNotes();
    let contact;
    if (notesAllowed) {
      try {
        contact = exactContact(id, [...keys, $.CNContactNoteKey]);
      } catch (error) {
        if (error.code !== unauthorizedKeys) throw error;
      }
    }
    const note = contact && contact.isKeyAvailable($.CNContactNoteKey) ? str(contact.note) : '';
    if (!contact) contact = exactContact(id, keys);
    const birthday = civilDate(contact.birthday);
    const extra = {
      prefix: str(contact.namePrefix), middleName: str(contact.middleName),
      suffix: str(contact.nameSuffix), nickname: str(contact.nickname),
      dates: map(contact.dates, item => ({ label: label(item, 'date'), value: civilDate(item.value) })),
      urls: map(contact.urlAddresses, item => ({ label: label(item, 'url'), value: str(item.value) })),
      relatedNames: map(contact.contactRelations, item => ({ label: label(item, 'relation'), value: str(item.value.name) }))
    };
    for (const key of Object.keys(extra)) if (!extra[key].length) delete extra[key];
    return {
      ...fields(contact),
      ...extra,
      department: str(contact.departmentName),
      note,
      birthday: birthday && !birthday.startsWith('--') ? birthday + 'T00:00:00.000Z' : birthday,
      emails: map(contact.emailAddresses, item => ({ label: label(item, 'email'), value: str(item.value) })),
      phones: map(contact.phoneNumbers, item => ({ label: label(item, 'phone'), value: str(item.value.stringValue) })),
      addresses: map(contact.postalAddresses, item => ({
        label: label(item, 'address'),
        street: str(item.value.street),
        city: str(item.value.city),
        state: str(item.value.state),
        zip: str(item.value.postalCode),
        country: str(item.value.country)
      }))
    };
  }

  function photo(id) {
    const image = exactContact(id, [idKey, $.CNContactImageDataKey]).imageData;
    if (!present(image) || !Number(image.length)) return null;
    if (Number(image.length) > ${maxPhotoBytes}) throw new Error('Contact photo exceeds 10 MiB.');
    return str(image.base64EncodedStringWithOptions(0));
  }

  function dateParts(value) {
    const parts = $.NSDateComponents.alloc.init;
    const [year, month, day] = value.split('-').map(Number);
    parts.year = year;
    parts.month = month;
    parts.day = day;
    return parts;
  }

  function postalAddress(item) {
    const address = $.CNMutablePostalAddress.alloc.init;
    address.street = item.street || '';
    address.city = item.city || '';
    address.state = item.state || '';
    address.postalCode = item.zip || '';
    address.country = item.country || '';
    return address;
  }

  function create(data) {
    const contact = $.CNMutableContact.alloc.init;
    const request = $.CNSaveRequest.alloc.init;
    const error = $();
    let container = $();
    if (data.accountId !== undefined) {
      if (!data.accountId) throw new Error('Contact account ID is empty.');
      const predicate = $.CNContainer.predicateForContainersWithIdentifiers($([data.accountId]));
      const containers = store.containersMatchingPredicateError(predicate, error);
      if (!present(containers)) fail(error, 'Could not look up the contact account');
      if (Number(containers.count) !== 1 || str(containers.objectAtIndex(0).identifier) !== data.accountId) {
        throw new Error('Contact account not found.');
      }
      container = data.accountId;
    }
    if (data.note && !canAccessNotes()) throw new Error('Access to the contact note field is not authorized.');

    contact.givenName = data.firstName || (!data.lastName && data.displayName) || '';
    contact.familyName = data.lastName || '';
    contact.organizationName = data.organization || '';
    contact.jobTitle = data.jobTitle || '';
    if (data.prefix) contact.namePrefix = data.prefix;
    if (data.middleName) contact.middleName = data.middleName;
    if (data.suffix) contact.nameSuffix = data.suffix;
    if (data.nickname) contact.nickname = data.nickname;
    if (data.department) contact.departmentName = data.department;
    if (data.birthday) contact.birthday = dateParts(data.birthday);
    if (data.anniversary) contact.dates = $([$.CNLabeledValue.labeledValueWithLabelValue(
      $.CNLabelDateAnniversary, dateParts(data.anniversary)
    )]);
    function assign(property, list, make, primary, defaultLabel) {
      const values = (list || []).map(item => $.CNLabeledValue.labeledValueWithLabelValue(
        $(item.label || 'other'), make(item)
      ));
      if (primary) values.unshift($.CNLabeledValue.labeledValueWithLabelValue(defaultLabel, make({ value: primary })));
      if (values.length) contact[property] = $(values);
    }
    assign('emailAddresses', data.emails, item => $(item.value), data.email, $.CNLabelWork);
    assign('phoneNumbers', data.phones, item => $.CNPhoneNumber.phoneNumberWithStringValue(item.value), data.phone, $.CNLabelPhoneNumberMobile);
    assign('urlAddresses', data.urls, item => $(item.value));
    assign('postalAddresses', data.addresses, postalAddress);
    assign('contactRelations', data.relatedNames, item => $.CNContactRelation.contactRelationWithName(item.value));
    if (data.note) contact.note = data.note;

    request.addContactToContainerWithIdentifier(contact, container);
    if (!store.executeSaveRequestError(request, error)) fail(error, 'Could not save contact in the requested account');
    return str(contact.identifier);
  }

  const possibleRetry = Symbol('missing selector with existing destination');
  function updateEntries(list, value, selector, { field, readValue, makeValue, defaultLabel }) {
    const entries = map(list, item => item);
    const values = entries.map(readValue);
    if (selector === undefined) {
      if (values.includes(value)) return;
      entries.push($.CNLabeledValue.labeledValueWithLabelValue(defaultLabel, makeValue(value)));
    } else {
      const index = values.indexOf(selector);
      if (index !== values.lastIndexOf(selector)) {
        throw new Error('The ' + field + ' replacement selector is ambiguous.');
      }
      if (index === -1) {
        if (values.includes(value)) return possibleRetry;
        throw new Error('The ' + field + ' replacement target was not found.');
      }
      if (selector === value) return;
      if (values.includes(value)) throw new Error('Replacing this ' + field + ' would create a duplicate.');
      entries[index] = entries[index].labeledValueBySettingValue(makeValue(value));
    }
    return $(entries);
  }

  function update(id, data) {
    if (typeof id !== 'string' || !id.trim()) throw new Error('Contact ID is required.');
    const scalars = [
      ['firstName', 'givenName', $.CNContactGivenNameKey],
      ['lastName', 'familyName', $.CNContactFamilyNameKey],
      ['organization', 'organizationName', $.CNContactOrganizationNameKey],
      ['jobTitle', 'jobTitle', $.CNContactJobTitleKey],
      ['note', 'note', $.CNContactNoteKey]
    ].filter(([field]) => data[field] !== undefined);
    const collections = [{
      field: 'email', selector: 'replaceEmail', property: 'emailAddresses', key: $.CNContactEmailAddressesKey,
      readValue: item => str(item.value), makeValue: value => $(value), defaultLabel: $.CNLabelWork
    }, {
      field: 'phone', selector: 'replacePhone', property: 'phoneNumbers', key: $.CNContactPhoneNumbersKey,
      readValue: item => str(item.value.stringValue),
      makeValue: value => $.CNPhoneNumber.phoneNumberWithStringValue(value), defaultLabel: $.CNLabelPhoneNumberMobile
    }];
    for (const { field, selector } of collections) {
      for (const name of [field, selector]) {
        if (data[name] !== undefined && (typeof data[name] !== 'string' || !data[name].trim())) {
          throw new Error(name + ' must be a nonblank string.');
        }
      }
      if (data[selector] !== undefined && data[field] === undefined) {
        throw new Error(selector + ' requires ' + field + '.');
      }
    }
    const selected = collections.filter(({ field }) => data[field] !== undefined);
    if (!scalars.length && !selected.length) throw new Error('At least one contact edit is required.');
    if (data.note !== undefined && !canAccessNotes()) {
      throw new Error('Access to the contact note field is not authorized.');
    }

    const keys = [idKey, ...scalars.map(([, , key]) => key), ...selected.map(({ key }) => key)];
    const contact = exactContact(id, keys);
    if (data.note !== undefined && !contact.isKeyAvailable($.CNContactNoteKey)) {
      throw new Error('Access to the contact note field is not authorized.');
    }
    const changes = [];
    for (const [field, property] of scalars) {
      if (str(contact[property]) !== data[field]) changes.push([property, data[field]]);
    }
    let missingSelector;
    for (const collection of selected) {
      const { field, selector, property } = collection;
      const entries = updateEntries(contact[property], data[field], data[selector], collection);
      if (entries === possibleRetry) missingSelector = field;
      else if (entries !== undefined) changes.push([property, entries]);
    }
    if (!changes.length) return true;
    if (missingSelector) throw new Error('The ' + missingSelector + ' replacement target was not found.');

    const mutable = contact.mutableCopy;
    for (const [property, value] of changes) mutable[property] = value;
    const request = $.CNSaveRequest.alloc.init;
    const error = $();
    request.updateContact(mutable);
    if (!store.executeSaveRequestError(request, error)) fail(error, 'Could not save contact update');
    return true;
  }

  function remove(id) {
    const contact = exactContact(id, [idKey]);
    const request = $.CNSaveRequest.alloc.init;
    const error = $();
    request.deleteContact(contact.mutableCopy);
    if (!store.executeSaveRequestError(request, error)) fail(error, 'Could not delete contact');
    return true;
  }
`;

async function runContacts(operation, data) {
  // Encode JSON as a string literal, never as executable input.
  const input = JSON.stringify(JSON.stringify(data)).replace(/[\u2028\u2029]/g, char =>
    char === '\u2028' ? '\\u2028' : '\\u2029');
  const result = await runJXA(`
    ${FRAMEWORK_CONTACTS}
    const data = JSON.parse(${input});
    JSON.stringify(${operation});
  `);
  return JSON.parse(result);
}

async function listContacts(count = 25) {
  return runContacts('summaries(data.count)', { count });
}

async function searchContacts(query, count = 25) {
  return runContacts('summaries(data.count, data.query)', { count, query });
}

async function contactPage(query, count, offset, range) {
  return runContacts('summaries(data.count, data.query, data.offset, data.range)', { count, query, offset, range });
}

async function getPhoto(contactId) {
  return runContacts('photo(data.id)', { id: contactId });
}

async function readContact(contactId) {
  return runContacts('details(data.id)', { id: contactId });
}

async function createContact(options) {
  const id = await runContacts('create(data)', options);
  return { success: true, id, message: 'Contact created successfully' };
}

/**
 * Update a contact
 * @param {string} contactId - Contact ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object>} - Result
 */
async function updateContact(contactId, updates) {
  await runContacts('update(data.id, data.updates)', { id: contactId, updates });
  return { success: true, message: 'Contact updated successfully' };
}

/**
 * Delete a contact
 * @param {string} contactId - Contact ID
 * @returns {Promise<Object>} - Result
 */
async function deleteContact(contactId) {
  await runContacts('remove(data.id)', { id: contactId });
  return { success: true, message: 'Contact deleted successfully' };
}

// Contacts.app's scripting dictionary has no "account" class, so
// `Application('Contacts').accounts()` always fails with -1708 (#21).
// Accounts are CNContainers in the Contacts framework, reached through the
// JXA ObjC bridge; the first call shows the Contacts permission prompt
// (Privacy & Security > Contacts) for the app hosting the server.
const CONTACTS_PRELUDE = `
  ObjC.import('Contacts');
  const store = $.CNContactStore.alloc.init;
  const TYPES = { 1: 'local', 2: 'exchange', 3: 'cardDAV' };
  const containers = store.containersMatchingPredicateError($(), $());
  if (!containers || containers.isNil()) {
    throw new Error('Contacts access denied. Grant it under System Settings > Privacy & Security > Contacts.');
  }
  const groupsIn = (containerId) =>
    store.groupsMatchingPredicateError($.CNGroup.predicateForGroupsInContainerWithIdentifier(containerId), $());
  const each = (list, fn) => { for (let i = 0; i < list.count; i++) fn(list.objectAtIndex(i)); };
`;

/**
 * List all contact accounts (iCloud, Google, Exchange, On My Mac)
 * @returns {Promise<Array>} - List of accounts
 */
async function listAccounts() {
  const script = `
    ${CONTACTS_PRELUDE}
    const result = [];
    each(containers, (c) => {
      const id = ObjC.unwrap(c.identifier);
      result.push({
        id,
        name: ObjC.unwrap(c.name) || '',
        type: TYPES[Number(c.type)] || 'unknown',
        groupCount: Number(groupsIn(id).count)
      });
    });
    JSON.stringify(result);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

/**
 * List contact groups
 * @param {string} accountId - Optional account ID to filter by
 * @returns {Promise<Array>} - List of groups
 */
async function listGroups(accountId = null) {
  const script = `
    ${CONTACTS_PRELUDE}
    const wanted = ${JSON.stringify(accountId)};
    const result = [];
    each(containers, (c) => {
      const cid = ObjC.unwrap(c.identifier);
      if (wanted && cid !== wanted) return;
      each(groupsIn(cid), (g) => {
        const gid = ObjC.unwrap(g.identifier);
        const people = store.unifiedContactsMatchingPredicateKeysToFetchError(
          $.CNContact.predicateForContactsInGroupWithIdentifier(gid), $([]), $());
        result.push({
          id: gid,
          name: ObjC.unwrap(g.name) || '',
          accountId: cid,
          accountName: ObjC.unwrap(c.name) || '',
          contactCount: people && !people.isNil() ? Number(people.count) : 0
        });
      });
    });
    JSON.stringify(result);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

module.exports = {
  getPhoto,
  contactPage,
  listContacts,
  searchContacts,
  readContact,
  createContact,
  updateContact,
  deleteContact,
  listAccounts,
  listGroups
};
