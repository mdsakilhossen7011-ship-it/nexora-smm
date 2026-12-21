'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConnectionUrl, listMigrations } = require('../scripts/mysql-migrate');

test('migration runner prefers MYSQL_DATABASE_URL, matching the runtime adapter', () => {
  const url = buildConnectionUrl({
    MYSQL_DATABASE_URL: 'mysql://user:pass@127.0.0.1:3306/nexora',
    MYSQL_URL: 'mysql://legacy:legacy@127.0.0.1/old_db'
  });
  const parsed = new URL(url);
  assert.equal(parsed.hostname, '127.0.0.1');
  assert.equal(parsed.pathname, '/nexora');
  assert.equal(parsed.searchParams.get('multipleStatements'), 'true');
  assert.equal(parsed.searchParams.get('charset'), 'utf8mb4');
});

test('migration runner keeps MYSQL_URL as a backwards-compatible fallback', () => {
  const url = new URL(buildConnectionUrl({
    MYSQL_URL: 'mysql://user:pass@localhost/db?charset=latin1&multipleStatements=false&ssl=true'
  }));
  assert.equal(url.searchParams.get('charset'), 'utf8mb4');
  assert.equal(url.searchParams.get('multipleStatements'), 'true');
  assert.equal(url.searchParams.get('ssl'), 'true');
});

test('migration runner refuses missing or malformed database URLs before connecting', () => {
  assert.throws(() => buildConnectionUrl({}), /MYSQL_DATABASE_URL.*MYSQL_URL/);
  assert.throws(() => buildConnectionUrl({ MYSQL_DATABASE_URL: 'postgres://user:pass@host/db' }), /mysql:\/\//);
  assert.throws(() => buildConnectionUrl({ MYSQL_DATABASE_URL: 'mysql://host' }), /username, host, and database/);
});

test('migration files are date-prefixed and sorted', () => {
  const files = listMigrations();
  assert.ok(files.length > 0);
  assert.deepEqual(files, [...files].sort());
  assert.ok(files.every(name => /^\d{8}_[a-z0-9_-]+\.sql$/i.test(name)));
});
