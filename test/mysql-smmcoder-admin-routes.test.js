"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlSmmCoderAdminRoutes } = require("../server/mysql-smmcoder-admin-routes");

function makeHarness({ apiKey = "secret", raw = [{ service: "101", name: "Instagram Followers", rate: 0.5, min: 10, max: 10000, category: "instagram", type: "Default", refill: true, cancel: false }], existing = null } = {}) {
  const routes = new Map(), calls = [], commits = { begin: 0, commit: 0, rollback: 0, release: 0 };
  const client = {
    begin: async () => { commits.begin++; },
    commit: async () => { commits.commit++; },
    rollback: async () => { commits.rollback++; },
    release: () => { commits.release++; },
    query: async (sql, params = []) => {
      calls.push({ sql, params });
      if (sql.startsWith("SELECT id,enabled FROM services")) return { rowCount: existing ? 1 : 0, rows: existing ? [existing] : [] };
      if (sql.startsWith("SELECT COUNT(*)")) return { rowCount: 1, rows: [{ count: 0 }] };
      return { rowCount: 1, rows: [] };
    }
  };
  const pool = { connect: async () => client };
  const app = { get: (path, ...args) => routes.set("GET " + path, args.at(-1)), post: (path, ...args) => routes.set("POST " + path, args.at(-1)) };
  const smmCoderRequest = async action => action === "balance" ? { balance: "12.5", currency: "USD" } : raw;
  registerMysqlSmmCoderAdminRoutes(app, {
    pool, requireAuth: (_req,_res,next)=>next(), requireAdmin: (_req,_res,next)=>next(),
    smmCoderRequest, categoryFor: item => item.category,
    serviceKindFor: () => "followers",
    selectBalancedServices: items => items.slice(0, 200),
    apiKey, logger: { warn() {}, error() {} }
  });
  function response() {
    return { statusCode: 200, body: null, headers: {},
      status(code) { this.statusCode = code; return this; },
      set(key,value) { this.headers[key]=value; return this; },
      json(value) { this.body=value; return this; } };
  }
  return { routes, calls, commits, response };
}

test("status reports missing API key without calling supplier", async () => {
  const h = makeHarness({ apiKey: "" }), res = h.response();
  await h.routes.get("GET /api/admin/smmcoder/status")({ user: { id: "admin" } }, res, e => { throw e; });
  assert.equal(res.body.configured, false);
});

test("sync imports new services disabled and commits transaction", async () => {
  const h = makeHarness(), res = h.response();
  await h.routes.get("POST /api/admin/smmcoder/sync")({ user: { id: "admin" } }, res, e => { throw e; });
  assert.equal(res.body.importedCount, 1);
  assert.equal(res.body.enabled, false);
  assert.equal(h.commits.begin, 1);
  assert.equal(h.commits.commit, 1);
  assert.equal(h.commits.rollback, 0);
  const insert = h.calls.find(x => x.sql.startsWith("INSERT INTO services"));
  assert.ok(insert);
  assert.match(insert.sql, /FALSE/);
  assert.equal(insert.params[11], "smmcoder:101");
});

test("sync updates only supplier prices for existing service", async () => {
  const h = makeHarness({ existing: { id: "existing-id", enabled: 1 } }), res = h.response();
  await h.routes.get("POST /api/admin/smmcoder/sync")({ user: { id: "admin" } }, res, e => { throw e; });
  assert.equal(res.body.updatedCount, 1);
  assert.equal(res.body.updated[0].enabled, 1);
  assert.equal(h.calls.some(x => x.sql.startsWith("INSERT INTO services")), false);
  assert.ok(h.calls.some(x => x.sql.startsWith("UPDATE services SET price_per_1000_minor")));
});

test("sync rejects malformed supplier catalogue without database transaction", async () => {
  const h = makeHarness({ raw: { error: "bad" } }), res = h.response();
  await h.routes.get("POST /api/admin/smmcoder/sync")({ user: { id: "admin" } }, res, e => { throw e; });
  assert.equal(res.statusCode, 502);
  assert.equal(h.commits.begin, 0);
});
