/**
 * The numbered changes of the schema. Each one only adds, and none is ever edited after a release.
 * An index on a column that changes costs one more written row for each save, so there is none.
 */
export const CHANGES = [
  `CREATE TABLE notes (
     id TEXT PRIMARY KEY,
     version INTEGER NOT NULL,       -- the number of the last change of any kind. Together these are the change log
     text_version INTEGER NOT NULL,  -- the number of the change that made this text
     title TEXT NOT NULL,
     preview TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL,    -- when this text was saved
     deleted_at INTEGER,
     conflict_of TEXT,
     text TEXT NOT NULL              -- last, so that a list does not read it
   );

   -- The other part of the change log: notes that are gone for good, one small row each.
   CREATE TABLE removed_notes (id TEXT PRIMARY KEY, version INTEGER NOT NULL) WITHOUT ROWID;

   CREATE TABLE note_versions (
     note_id TEXT NOT NULL,
     version INTEGER NOT NULL,       -- the text_version of the note at that time
     saved_at INTEGER NOT NULL,
     kept_at INTEGER NOT NULL,
     text TEXT NOT NULL,
     PRIMARY KEY (note_id, version)
   ) WITHOUT ROWID;

   -- The answer to each write, so that a repeated write gets it again.
   CREATE TABLE answers (
     save_id TEXT PRIMARY KEY,
     asked TEXT NOT NULL,            -- a hash of the whole write
     answer TEXT NOT NULL,
     at INTEGER NOT NULL
   ) WITHOUT ROWID;`,

  // The search index has the words of the notes, and no copy of a text. The categories keep the vowel signs of Bangla
  // inside its words. `searched` says which text of a note is in the index. search.ts fills both before a search.
  `CREATE VIRTUAL TABLE search USING fts5 (
     text, content = '', contentless_delete = 1, tokenize = "unicode61 remove_diacritics 2 categories 'L* N* Co Mn Mc'"
   );
   CREATE TABLE searched (number INTEGER PRIMARY KEY, note_id TEXT NOT NULL UNIQUE, text_version INTEGER NOT NULL);`,

  // Only the built-in login uses these two. logins.ts describes them.
  `CREATE TABLE logins (
     hash TEXT PRIMARY KEY,          -- of the cookie or the token, which are not stored
     id TEXT NOT NULL,               -- the name of this row for the page
     kind TEXT NOT NULL,             -- 'person' for a browser, 'device' for the token of a program
     name TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     used_at INTEGER NOT NULL,
     ends_at INTEGER                 -- null for a token
   ) WITHOUT ROWID;
   CREATE TABLE wrong_passwords (sender TEXT PRIMARY KEY, paid_at INTEGER NOT NULL) WITHOUT ROWID;`,
];

/** Applies the changes that this database does not have yet. */
export function migrate(storage: DurableObjectStorage, changes = CHANGES): void {
  const { sql } = storage;
  sql.exec("CREATE TABLE IF NOT EXISTS schema_changes (number INTEGER PRIMARY KEY)");
  const { done } = sql.exec<{ done: number }>("SELECT coalesce(max(number), 0) AS done FROM schema_changes").one();
  for (let number = done + 1; number <= changes.length; number++) {
    storage.transactionSync(() => {
      sql.exec(changes[number - 1]!);
      sql.exec("INSERT INTO schema_changes VALUES (?)", number);
    });
  }
}
