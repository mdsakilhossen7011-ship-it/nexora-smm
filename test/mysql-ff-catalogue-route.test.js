"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlFFCatalogueRoute, FF_RESELLER_CATALOGUE } = require("../server/mysql-ff-catalogue-route");

function setup(pool) {
  const routes = new Map();
  const app = { post(path, ...handlers) { routes.set("POST " + path, handlers); } };
  const pass = (_req, _res, next) => next();
  registerMysqlFFCatalogueRoute(app, { pool, requireAuth: pass, requireAdmin: pass });
  return routes;
}
function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

test("MySQL Free Fire catalogue route is registered and contains the full 32-package catalogue", () => {
  const pool = { async connect() { throw new Error("not called"); } };
  assert.ok(setup(pool).has("POST /api/admin/ff-reseller/import-catalogue"));
  assert.equal(FF_RESELLER_CATALOGUE.length, 32);
});

test("catalogue import inserts new packages disabled and audits the result in one transaction", async () => {
  const calls = [];
  const client = {
    async begin() { calls.push("BEGIN"); },
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT id FROM services")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 1 };
    },
    async commit() { calls.push("COMMIT"); },
    async rollback() { calls.push("ROLLBACK"); },
    release() { calls.push("RELEASE"); }
  };
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/ff-reseller/import-catalogue").at(-1);
  const res = response();
  await handler({ user: { id: "admin-1" } }, res, error => { throw error; });
  assert.equal(res.body.total, 32);
  assert.equal(res.body.importedCount, 32);
  assert.equal(res.body.skippedCount, 0);
  assert.equal(res.body.enabled, false);
  const inserts = calls.filter(x => x && typeof x === "object" && x.sql.startsWith("INSERT INTO services"));
  assert.equal(inserts.length, 32);
  assert.ok(inserts.every(x => x.sql.includes("FALSE")));
  assert.equal(inserts[0].params[3], 78000);
  assert.ok(calls.includes("COMMIT"));
  assert.ok(calls.includes("RELEASE"));
  assert.ok(calls.some(x => x && typeof x === "object" && x.sql.startsWith("INSERT INTO audit_logs")));
});

test("already imported supplier tags are skipped without duplicate service inserts", async () => {
  let serviceInsertCount = 0;
  const client = {
    async begin() {},
    async query(sql) {
      if (sql.startsWith("SELECT id FROM services")) return { rows: [{ id: "existing" }], rowCount: 1 };
      if (sql.startsWith("INSERT INTO services")) serviceInsertCount++;
      return { rows: [], rowCount: 1 };
    },
    async commit() {},
    async rollback() {},
    release() {}
  };
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/ff-reseller/import-catalogue").at(-1);
  const res = response();
  await handler({ user: { id: "admin-1" } }, res, error => { throw error; });
  assert.equal(serviceInsertCount, 0);
  assert.equal(res.body.importedCount, 0);
  assert.equal(res.body.skippedCount, 32);
  assert.equal(res.body.skipped[0].reason, "Already imported");
});

test("catalogue import rolls back and releases the connection when an insert fails", async () => {
  const events = [];
  const client = {
    async begin() { events.push("begin"); },
    async query(sql) {
      if (sql.startsWith("SELECT id FROM services")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("INSERT INTO services")) throw new Error("insert failed");
      return { rows: [], rowCount: 1 };
    },
    async commit() { events.push("commit"); },
    async rollback() { events.push("rollback"); },
    release() { events.push("release"); }
  };
  const handler = setup({ async connect() { return client; } }).get("POST /api/admin/ff-reseller/import-catalogue").at(-1);
  const res = response();
  await assert.rejects(handler({ user: { id: "admin-1" } }, res, error => { throw error; }), /insert failed/);
  assert.deepEqual(events, ["begin", "rollback", "release"]);
});
