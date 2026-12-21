"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

test("MySQL schema preserves the active API-key partial-index lookup", async () => {
  const root = path.join(__dirname, "..");
  const [postgres, draft, migration] = await Promise.all([
    fs.readFile(path.join(root, "database/schema.sql"), "utf8"),
    fs.readFile(path.join(root, "database/schema.mysql.draft.sql"), "utf8"),
    fs.readFile(path.join(root, "database/migrations/mysql/20261221_user_api_keys_active_lookup.sql"), "utf8")
  ]);

  assert.match(postgres, /CREATE INDEX IF NOT EXISTS user_api_keys_user_active_idx ON user_api_keys\s*\(user_id,\s*created_at DESC\)\s*WHERE revoked_at IS NULL/i);
  for (const [label, sql] of [["draft", draft], ["migration", migration]]) {
    assert.match(sql, /user_api_keys_active_lookup_idx/i, label + " must define the active-key lookup index");
    assert.match(sql, /user_id,\s*revoked_at,\s*created_at DESC/i, label + " must index user, revocation state, and newest key");
  }
});
