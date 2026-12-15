/**
 * IMAP client wrapper for iCloud Mail
 */

const Imap = require('imap');
const { simpleParser } = require('mailparser');
const config = require('../config');
const { getCredentials } = require('../auth');

/**
 * Create IMAP connection
 */
function createConnection() {
  const creds = getCredentials();

  return new Imap({
    user: creds.email,
    password: creds.password,
    host: config.IMAP.HOST,
    port: config.IMAP.PORT,
    tls: config.IMAP.TLS,
    authTimeout: config.IMAP.AUTH_TIMEOUT,
    connTimeout: config.IMAP.CONN_TIMEOUT
  });
}

/**
 * Execute IMAP operation with connection management
 */
function withImap(operation, timeoutMs) {
  let timer;
  return new Promise((resolve, reject) => {
    const imap = createConnection();

    // SMTP has already succeeded when filing a Sent copy. Bound the entire
    // connection and APPEND so a stalled IMAP server cannot hide that result.
    if (timeoutMs) {
      timer = setTimeout(() => {
        reject(new Error('IMAP APPEND timed out'));
        imap.destroy();
      }, timeoutMs);
      imap.once('close', () => reject(new Error('IMAP connection closed before APPEND completed')));
    }

    imap.once('ready', async () => {
      try {
        const result = await operation(imap);
        imap.end();
        resolve(result);
      } catch (err) {
        imap.end();
        reject(err);
      }
    });

    imap.once('error', (err) => {
      if (err.message?.includes('AUTHENTICATIONFAILED')) {
        reject(new Error('UNAUTHORIZED'));
      } else {
        reject(err);
      }
    });

    imap.connect();
  }).finally(() => clearTimeout(timer));
}

/**
 * Get folder name from user-friendly name
 */
function getFolderName(folder) {
  const lower = (folder || 'inbox').toLowerCase();
  return config.EMAIL_FOLDERS[lower] || folder;
}

/**
 * Append a raw MIME message to a folder (used to save a Sent copy)
 */
function appendToFolder(message, folder = 'sent', flags = ['\\Seen']) {
  const folderName = getFolderName(folder);

  return withImap((imap) => new Promise((resolve, reject) => {
    imap.append(message, { mailbox: folderName, flags, date: new Date() }, (err) => {
      if (err) reject(err);
      else resolve(true);
    });
  }), 15000);
}

/**
 * List emails from a folder
 */
async function listEmails(folder = 'inbox', count = 25) {
  return withImap(async (imap) => {
    return new Promise((resolve, reject) => {
      const folderName = getFolderName(folder);

      imap.openBox(folderName, true, (err, box) => {
        if (err) {
          reject(err);
          return;
        }

        const total = box.messages.total;
        if (total === 0) {
          resolve([]);
          return;
        }

        // Fetch most recent emails
        const start = Math.max(1, total - count + 1);
        const range = `${start}:${total}`;

        const emails = [];
        const fetch = imap.seq.fetch(range, {
          bodies: ['HEADER.FIELDS (FROM TO SUBJECT DATE)'],
          struct: true
        });

        fetch.on('message', (msg, seqno) => {
          const email = { seqno, uid: null };

          msg.on('body', (stream, info) => {
            const chunks = [];
            stream.on('data', (chunk) => chunks.push(chunk));
            stream.on('end', () => {
              const headers = parseHeaderChunks(chunks);
              email.from = headers.from?.[0] || '';
              email.to = headers.to?.[0] || '';
              email.subject = headers.subject?.[0] || '(No subject)';
              email.date = headers.date?.[0] || '';
            });
          });

          msg.once('attributes', (attrs) => {
            email.uid = attrs.uid;
            email.flags = attrs.flags || [];
          });

          msg.once('end', () => {
            emails.push(email);
          });
        });

        fetch.once('error', reject);
        fetch.once('end', () => {
          // Sort by date descending (newest first)
          emails.sort((a, b) => new Date(b.date) - new Date(a.date));
          resolve(emails);
        });
      });
    });
  });
}

// Let mailparser decode each part using its declared MIME charset (#48).
function parseMessageChunks(chunks) {
  return simpleParser(Buffer.concat(chunks));
}

// Decode the header bytes once after all chunks arrive so a multi-byte UTF-8
// character split across reads is not corrupted (#53).
function parseHeaderChunks(chunks) {
  return Imap.parseHeader(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Read full email content
 */
async function readEmail(uid, folder = 'inbox') {
  return withImap(async (imap) => {
    return new Promise((resolve, reject) => {
      const folderName = getFolderName(folder);

      imap.openBox(folderName, true, (err) => {
        if (err) {
          reject(err);
          return;
        }

        const fetch = imap.fetch(uid, { bodies: '' });
        const chunks = [];

        fetch.on('message', (msg) => {
          msg.on('body', (stream) => {
            stream.once('error', reject);
            stream.on('data', chunk => chunks.push(chunk));
          });
        });

        fetch.once('error', reject);
        fetch.once('end', async () => {
          try {
            const parsed = await parseMessageChunks(chunks);
            resolve({
              uid,
              from: parsed.from?.text || '',
              to: parsed.to?.text || '',
              cc: parsed.cc?.text || '',
              subject: parsed.subject || '(No subject)',
              date: parsed.date,
              text: parsed.text || '',
              html: parsed.html || '',
              attachments: (parsed.attachments || []).map(a => ({
                filename: a.filename,
                contentType: a.contentType,
                size: a.size
              }))
            });
          } catch (parseErr) {
            reject(parseErr);
          }
        });
      });
    });
  });
}

/**
 * Search emails
 */
async function searchEmails(criteria, folder = 'inbox', count = 25) {
  return withImap(async (imap) => {
    return new Promise((resolve, reject) => {
      const folderName = getFolderName(folder);

      imap.openBox(folderName, true, (err, box) => {
        if (err) {
          reject(err);
          return;
        }

        // Build IMAP search criteria
        const searchCriteria = [];

        if (criteria.from) {
          searchCriteria.push(['FROM', criteria.from]);
        }
        if (criteria.subject) {
          searchCriteria.push(['SUBJECT', criteria.subject]);
        }
        if (criteria.since) {
          searchCriteria.push(['SINCE', criteria.since]);
        }
        if (criteria.before) {
          searchCriteria.push(['BEFORE', criteria.before]);
        }
        if (criteria.unseen) {
          searchCriteria.push('UNSEEN');
        }
        if (criteria.text) {
          searchCriteria.push(['TEXT', criteria.text]);
        }

        // Default to ALL if no criteria
        if (searchCriteria.length === 0) {
          searchCriteria.push('ALL');
        }

        imap.search(searchCriteria, (err, uids) => {
          if (err) {
            reject(err);
            return;
          }

          if (!uids || uids.length === 0) {
            resolve([]);
            return;
          }

          // Get most recent results
          const recentUids = uids.slice(-count);

          const emails = [];
          const fetch = imap.fetch(recentUids, {
            bodies: ['HEADER.FIELDS (FROM TO SUBJECT DATE)'],
            struct: true
          });

          fetch.on('message', (msg, seqno) => {
            const email = { seqno };

            msg.on('body', (stream) => {
              const chunks = [];
              stream.on('data', (chunk) => chunks.push(chunk));
              stream.on('end', () => {
                const headers = parseHeaderChunks(chunks);
                email.from = headers.from?.[0] || '';
                email.to = headers.to?.[0] || '';
                email.subject = headers.subject?.[0] || '(No subject)';
                email.date = headers.date?.[0] || '';
              });
            });

            msg.once('attributes', (attrs) => {
              email.uid = attrs.uid;
              email.flags = attrs.flags || [];
            });

            msg.once('end', () => {
              emails.push(email);
            });
          });

          fetch.once('error', reject);
          fetch.once('end', () => {
            emails.sort((a, b) => new Date(b.date) - new Date(a.date));
            resolve(emails);
          });
        });
      });
    });
  });
}

/**
 * Mark email as read/unread
 */
async function markAsRead(uid, folder = 'inbox', isRead = true) {
  return withImap(async (imap) => {
    return new Promise((resolve, reject) => {
      const folderName = getFolderName(folder);

      imap.openBox(folderName, false, (err) => {
        if (err) {
          reject(err);
          return;
        }

        const flags = ['\\Seen'];
        const method = isRead ? 'addFlags' : 'delFlags';

        imap[method](uid, flags, (err) => {
          if (err) {
            reject(err);
          } else {
            resolve(true);
          }
        });
      });
    });
  });
}

/**
 * List folders
 */
async function listFolders() {
  return withImap(async (imap) => {
    return new Promise((resolve, reject) => {
      imap.getBoxes((err, boxes) => {
        if (err) {
          reject(err);
          return;
        }

        const folders = [];

        function processBoxes(boxObj, prefix = '') {
          for (const [name, box] of Object.entries(boxObj)) {
            const fullPath = prefix ? `${prefix}${box.delimiter}${name}` : name;
            folders.push({
              name: fullPath,
              delimiter: box.delimiter,
              flags: box.attribs || []
            });

            if (box.children) {
              processBoxes(box.children, fullPath);
            }
          }
        }

        processBoxes(boxes);
        resolve(folders);
      });
    });
  });
}

module.exports = {
  parseMessageChunks,
  parseHeaderChunks,
  listEmails,
  readEmail,
  searchEmails,
  markAsRead,
  listFolders,
  getFolderName,
  appendToFolder
};
