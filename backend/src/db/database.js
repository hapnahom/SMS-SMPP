const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

class Database {
  constructor(dbPath) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.conn = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.conn.exec('PRAGMA journal_mode = WAL;');
    }
    this.conn.exec('PRAGMA foreign_keys = ON;');
    this.conn.exec('PRAGMA busy_timeout = 5000;');
  }

  exec(sql) {
    return this.conn.exec(sql);
  }

  query(sql, params = []) {
    return this.conn.prepare(sql).all(...params);
  }

  get(sql, params = []) {
    return this.conn.prepare(sql).get(...params) || null;
  }

  run(sql, params = []) {
    return this.conn.prepare(sql).run(...params);
  }

  transaction(fn) {
    this.conn.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.conn.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.conn.exec('ROLLBACK');
      } catch (_) {
        // Ignore rollback errors
      }
      throw err;
    }
  }

  close() {
    this.conn.close();
  }
}

module.exports = { Database };
