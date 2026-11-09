"use strict";

const { mkdirSync, chmodSync } = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

function openStore(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, "decision-v1.sqlite");
  const db = new DatabaseSync(file);
  chmodSync(file, 0o600);
  db.exec(`
    PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS decision_records (
      tenant TEXT NOT NULL, owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
      version INTEGER NOT NULL, updated INTEGER NOT NULL, payload TEXT NOT NULL,
      PRIMARY KEY (tenant, owner, kind, id)
    );
    CREATE TABLE IF NOT EXISTS decision_browser_sessions (
      tenant TEXT NOT NULL, id TEXT NOT NULL, expires INTEGER NOT NULL, PRIMARY KEY (tenant, id)
    );
  `);
  const find = db.prepare("SELECT payload FROM decision_records WHERE tenant=? AND owner=? AND kind=? AND id=?");
  const list = db.prepare("SELECT payload FROM decision_records WHERE tenant=? AND owner=? AND kind=? ORDER BY updated DESC, id LIMIT 50");
  const insert = db.prepare("INSERT OR IGNORE INTO decision_records VALUES (?,?,?,?,?,?,?)");
  const update = db.prepare("UPDATE decision_records SET version=?, updated=?, payload=? WHERE tenant=? AND owner=? AND kind=? AND id=? AND version=?");
  const addSession = db.prepare("INSERT INTO decision_browser_sessions VALUES (?,?,?)");
  const getSession = db.prepare("SELECT expires FROM decision_browser_sessions WHERE tenant=? AND id=?");
  const deleteExpiredSessions = db.prepare("DELETE FROM decision_browser_sessions WHERE expires<=?");
  const scope = (principal, kind) => [principal.tenant, principal.owner, kind];
  return {
    get(principal, kind, id) {
      const result = find.get(...scope(principal, kind), id);
      return result ? JSON.parse(result.payload) : null;
    },
    list(principal, kind) {
      return list.all(...scope(principal, kind)).map(row => JSON.parse(row.payload));
    },
    create(principal, kind, record) {
      return insert.run(...scope(principal, kind), record.id, record.version, record.updated, JSON.stringify(record)).changes === 1;
    },
    update(principal, kind, record, expectedVersion) {
      return update.run(record.version, record.updated, JSON.stringify(record), ...scope(principal, kind), record.id, expectedVersion).changes === 1;
    },
    startSession(tenant, id, now, expiry) {
      deleteExpiredSessions.run(now);
      addSession.run(tenant, id, expiry);
    },
    hasSession(tenant, id, now) {
      return (getSession.get(tenant, id)?.expires ?? 0) > now;
    },
    close() { db.close(); },
  };
}

module.exports = { openStore };
