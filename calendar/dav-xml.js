class SchedulingError extends Error {}
function check(condition, message = 'Cannot verify calendar ownership or scheduling identity.') {
  if (!condition) throw new SchedulingError(message);
}

const CALDAV = 'urn:ietf:params:xml:ns:caldav';


// Resolve namespaces at each level. A similarly named extension must never
// supply a principal, address or success code for a DAV property.
function children({ value, namespaces = {} }, name, namespace = 'DAV:') {
  check(value && typeof value === 'object');
  const matches = [];
  for (const [key, entries] of Object.entries(value)) {
    if (key.startsWith('@_') || key.split(':').pop() !== name) continue;
    for (const child of [].concat(entries)) {
      const scope = { ...namespaces };
      if (typeof child === 'object') {
        for (const [attr, uri] of Object.entries(child)) {
          if (attr === '@_xmlns' || attr.startsWith('@_xmlns:')) scope[attr] = uri;
        }
      }
      const [prefix, local] = key.split(':');
      check(scope[local ? '@_xmlns:' + prefix : '@_xmlns'] === namespace);
      matches.push({ value: child, namespaces: scope });
    }
  }
  return matches;
}

function one(parent, name, namespace) {
  const nodes = children(parent, name, namespace);
  check(nodes.length === 1);
  return nodes[0];
}

function leaf(node) {
  const { value } = node;
  if (typeof value === 'string') return value;
  check(value && typeof value['#text'] === 'string' &&
    Object.keys(value).every(key => key === '#text' || key.startsWith('@_')));
  return value['#text'];
}

module.exports = { SchedulingError, check, CALDAV, children, one, leaf };
