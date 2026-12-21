'use strict';

// Applies only ordered, reviewed SQL files in database/migrations/mysql.
// MySQL DDL implicitly commits: each migration must be independently safe to retry.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const mysql = require('mysql2/promise');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'database', 'migrations', 'mysql');

function listMigrations() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{8}_[a-z0-9_-]+\.sql$/i.test(name))
    .sort();
}

function buildConnectionUrl(env = process.env) {
  // Match the runtime adapter's canonical variable; retain MYSQL_URL for older setups.
  const raw = env.MYSQL_DATABASE_URL || env.MYSQL_URL;
  if (!raw) throw new Error('MYSQL_DATABASE_URL (or legacy MYSQL_URL) is required; no database was contacted.');
  let url;
  try { url = new URL(raw); } catch {
    throw new Error('MySQL database URL must be a valid mysql:// URL.');
  }
  if (!['mysql:', 'mysql2:'].includes(url.protocol) || !url.hostname || !url.username || !url.pathname || url.pathname === '/') {
    throw new Error('MySQL database URL must include mysql://, username, host, and database name.');
  }
  if (url.hash) throw new Error('MySQL database URL must not contain a fragment.');
  // URLSearchParams.set replaces duplicate options instead of appending conflicting values.
  url.searchParams.set('multipleStatements', 'true');
  url.searchParams.set('charset', 'utf8mb4');
  return url.toString();
}

async function run(argv = process.argv, env = process.env) {
  if (argv[2] !== 'apply') {
    throw new Error('Usage: npm run db:mysql:migrate -- apply');
  }

  const connection = await mysql.createConnection(buildConnectionUrl(env));

  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(160) PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    const [appliedRows] = await connection.query(
      'SELECT version, checksum FROM schema_migrations ORDER BY version'
    );
    const applied = new Map(appliedRows.map((row) => [row.version, row.checksum]));

    for (const filename of listMigrations()) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, filename), 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      if (applied.has(filename)) {
        if (applied.get(filename) !== checksum) {
          throw new Error(`Applied migration was edited: ${filename}. Add a new migration instead.`);
        }
        console.log(`SKIP ${filename}`);
        continue;
      }

      console.log(`APPLY ${filename}`);
      await connection.query(sql);
      await connection.execute(
        'INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)',
        [filename, checksum]
      );
      console.log(`DONE ${filename}`);
    }
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  run().catch((error) => {
    console.error('MySQL migration failed:', error.message);
    process.exitCode = 1;
  });
}

module.exports = { buildConnectionUrl, listMigrations, run };
