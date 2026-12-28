import Database from 'better-sqlite3';

const PATIENCE = 5000;

/**
 * Opens a database that several processes share. SQLite waits for a lock on ordinary writes but
 * not when a file switches to WAL, so agents that start together would see "database is locked".
 */
export function openDatabase(file: string): Database.Database {
  const db = new Database(file, { timeout: PATIENCE });
  const end = Date.now() + PATIENCE;
  for (;;) {
    try {
      if (db.pragma('journal_mode', { simple: true }) !== 'wal') db.pragma('journal_mode = WAL');
      return db;
    } catch (error) {
      const busy = (error as { code?: string }).code?.startsWith('SQLITE_BUSY');
      if (!busy || Date.now() > end) {
        db.close();
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
    }
  }
}
