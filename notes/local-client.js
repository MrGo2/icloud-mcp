/**
 * Local Notes Client
 * Accesses Notes.app via AppleScript
 */

const { runAppleScript, runJXA, escapeAppleScript, escapeJXA, asInt } = require('../utils/applescript');

/**
 * List note folders
 * @returns {Promise<Array>} - List of folders
 */
async function listNoteFolders() {
  const script = `
    const notes = Application('Notes');
    const folders = notes.folders();
    let result = [];

    for (let folder of folders) {
      try {
        result.push({
          id: folder.id(),
          name: folder.name(),
          noteCount: folder.notes().length
        });
      } catch (e) {}
    }

    JSON.stringify(result);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

/**
 * List notes
 * @param {string} folderName - Folder name (optional)
 * @param {number} count - Max notes to return
 * @returns {Promise<Array>} - List of notes
 */
async function listNotes(folderName = null, count = 25) {
  const script = `
    const notes = Application('Notes');
    const allNotes = [];
    const requested = "${escapeJXA(folderName)}";

    function appendFolder(folder) {
      const label = requested || folder.name();
      let batch;
      try {
        // Each column is a separate Apple event. Recheck membership and
        // order before pairing properties from a folder that can change.
        const ids = folder.notes.id();
        const names = folder.notes.name();
        const created = folder.notes.creationDate();
        const modified = folder.notes.modificationDate();
        const finalIds = folder.notes.id();
        if (![ids, names, created, modified, finalIds].every(col =>
          Array.isArray(col) && col.length === ids.length)) {
          throw new Error('Inconsistent Notes columns');
        }
        batch = ids.map((id, i) => {
          if (!id || id !== finalIds[i] || typeof names[i] !== 'string') {
            throw new Error('Inconsistent Notes row');
          }
          return {
            id, name: names[i], creationDate: created[i].toISOString(),
            modificationDate: modified[i].toISOString(), folder: label
          };
        });
      } catch (e) {
        // Retry only this folder. No bulk rows were appended, so a failed
        // conversion cannot duplicate a partial batch.
        for (const note of folder.notes()) {
          allNotes.push({
            id: note.id(),
            name: note.name(),
            creationDate: note.creationDate().toISOString(),
            modificationDate: note.modificationDate().toISOString(),
            folder: label
          });
        }
        return;
      }
      for (const row of batch) allNotes.push(row);
    }

    if (requested) {
      appendFolder(notes.folders.byName(requested));
    } else {
      for (const folder of notes.folders()) {
        try { appendFolder(folder); } catch (e) {}
      }
    }

    // Sort by modification date (newest first)
    allNotes.sort((a, b) => new Date(b.modificationDate) - new Date(a.modificationDate));
    JSON.stringify(allNotes.slice(0, ${asInt(count, 25)}));
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

/**
 * Read a note's content
 * @param {string} noteId - Note ID
 * @returns {Promise<Object>} - Note content
 */
async function readNote(noteId) {
  // JXA rejects a return statement outside a function.
  const script = `
    function findNote() {
      const notes = Application('Notes');
      const folders = notes.folders();

      for (let folder of folders) {
        try {
          const notesList = folder.notes();
          for (let note of notesList) {
            if (note.id() === "${escapeJXA(noteId)}") {
              // Get plain text by stripping HTML
              const body = note.body();
              const plaintext = note.plaintext();

              return {
                id: note.id(),
                name: note.name(),
                body: body,
                plaintext: plaintext,
                creationDate: note.creationDate().toISOString(),
                modificationDate: note.modificationDate().toISOString(),
                folder: folder.name()
              };
            }
          }
        } catch (e) {}
      }

      return null;
    }

    JSON.stringify(findNote());
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : null;
}

/**
 * Create a new note
 * @param {Object} options - Note options
 * @returns {Promise<Object>} - Created note info
 */
async function createNote({ title, body, folderName = 'Notes' }) {
  // Notes uses an HTML body. Split on real newlines BEFORE escaping: escaping
  // turns a newline into the two characters \ and n, so a replace afterwards
  // would find nothing and the note would render with literal \n in it.
  const htmlLines = String(body || '').split('\n').map(escapeAppleScript).join('<br>');
  const htmlBody = `<h1>${escapeAppleScript(title)}</h1><br>${htmlLines}`;

  const script = `
    tell application "Notes"
      tell folder "${escapeAppleScript(folderName)}"
        set newNote to make new note with properties {body:"${htmlBody}"}
        return id of newNote
      end tell
    end tell
  `;

  const id = await runAppleScript(script);
  return { success: true, id, message: 'Note created successfully' };
}

/**
 * Search notes
 * @param {string} query - Search query
 * @param {number} count - Max results
 * @returns {Promise<Array>} - Matching notes
 */
async function searchNotes(query, count = 25) {
  const searchTerm = escapeJXA(query.toLowerCase());
  const limit = asInt(count, 25);

  const script = `
    const notes = Application('Notes');
    const folders = notes.folders();
    let results = [];

    for (let folder of folders) {
      if (results.length >= ${limit}) break;

      try {
        const notesList = folder.notes();
        for (let note of notesList) {
          if (results.length >= ${limit}) break;

          const name = (note.name() || '').toLowerCase();
          const plaintext = (note.plaintext() || '').toLowerCase();

          if (name.includes("${searchTerm}") || plaintext.includes("${searchTerm}")) {
            results.push({
              id: note.id(),
              name: note.name(),
              creationDate: note.creationDate().toISOString(),
              modificationDate: note.modificationDate().toISOString(),
              folder: folder.name(),
              snippet: note.plaintext().substring(0, 200)
            });
          }
        }
      } catch (e) {}
    }

    JSON.stringify(results);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

module.exports = {
  listNoteFolders,
  listNotes,
  readNote,
  createNote,
  searchNotes
};
