"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { registerMysqlOrderCreateRoutes } = require("../server/mysql-order-create-routes");

function setup({ responses = [], transactionResponses = [], overrides = {} } = {}) {
  const routes = new Map();
  const calls = [];
  const app = {
    post(path, ...handlers) { routes.set(path, handlers[handlers.length - 1]); }
  };
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      return responses.shift() || { rows: [], rowCount: 0 };
    },
    async connect() {
      return {
        async begin() {}, async commit() {}, async rollback() {}, release() {},
        async query(sql, params = []) {
          calls.push({ sql, params, transaction: true });
          return transactionResponses.shift() || { rows: [], rowCount: 0 };
        }
      };
    }
  };
  const noop = async () => {};
  const registration = registerMysqlOrderCreateRoutes(app, {
    pool,
    requireAuth: noop,
    smmCoderRequest: noop,
    ffResellerRequest: noop,
    checkFFResellerUid: noop,
    ffProviderStatus: () => "processing",
    createFFWebhookToken: () => "test-token",
    asyncRoute: handler => handler,
    ...overrides
  });
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  return { routes, calls, res, registration };
}

test("MySQL order creation exposes the same handler for the developer API", () => {
  const { routes, registration } = setup();
  assert.equal(typeof registration.createOrder, "function");
  assert.equal(registration.createOrder, routes.get("/api/orders"));
});

test("MySQL order creation route registers without changing the PostgreSQL application", () => {
  const { routes } = setup();
  assert.equal(routes.has("/api/orders"), true);
});

test("invalid order payload is rejected before any database query", async () => {
  const { routes, calls, res } = setup();
  await routes.get("/api/orders")({ body: {}, user: { id: "user-1" } }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Invalid order details.");
  assert.equal(calls.length, 0);
});

test("unavailable service is rejected before wallet or supplier activity", async () => {
  const serviceId = "00000000-0000-4000-8000-000000000001";
  const { routes, calls, res } = setup({
    responses: [{ rows: [], rowCount: 0 }],
    transactionResponses: [{ rows: [], rowCount: 0 }, { rows: [], rowCount: 0 }]
  });
  await routes.get("/api/orders")({
    body: { serviceId, target: "https://example.com", quantity: 100 },
    user: { id: "00000000-0000-4000-8000-000000000002" }
  }, res, error => { throw error; });
  assert.equal(res.statusCode, 404);
  assert.equal(res.body.error, "Service unavailable.");
  assert.equal(calls.length, 3);
  assert.match(calls[0].sql, /enabled=TRUE/);
  assert.match(calls[2].sql, /enabled=TRUE/);
});

test("invalid Free Fire UID is rejected before transaction or balance debit", async () => {
  const serviceId = "00000000-0000-4000-8000-000000000001";
  const { routes, calls, res } = setup({
    responses: [{
      rows: [{ category: "free_fire", provider_service_id: "ffreseller:diamonds" }],
      rowCount: 1
    }],
    overrides: {
      checkFFResellerUid: async () => {
        throw Object.assign(new Error("Invalid UID"), { invalidUid: true });
      }
    }
  });
  await routes.get("/api/orders")({
    body: { serviceId, target: "123", quantity: 100 },
    user: { id: "00000000-0000-4000-8000-000000000002" }
  }, res, error => { throw error; });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.error, "Invalid Free Fire UID. Check the UID and try again.");
  assert.equal(calls.length, 1);
});

test("replayed order request ID returns the existing order without charging or resubmitting", async () => {
  const serviceId = "00000000-0000-4000-8000-000000000001";
  const requestId = "00000000-0000-4000-8000-000000000003";
  let supplierCalls = 0;
  const { routes, calls, res } = setup({
    responses: [{
      rows: [{ category: "instagram", provider_service_id: "smmcoder:123" }],
      rowCount: 1
    }],
    transactionResponses: [{
      rows: [{
        id: requestId,
        status: "processing",
        charge_minor: "250",
        created_at: "2026-12-20 12:00:00"
      }],
      rowCount: 1
    }],
    overrides: {
      smmCoderRequest: async () => { supplierCalls += 1; return { order: 98765 }; }
    }
  });

  await routes.get("/api/orders")({
    body: { serviceId, requestId, target: "https://example.com/profile", quantity: 100 },
    user: { id: "00000000-0000-4000-8000-000000000002" }
  }, res, error => { throw error; });

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.duplicate, true);
  assert.equal(res.body.order.id, requestId);
  assert.equal(supplierCalls, 0);
  assert.equal(calls.length, 2);
  assert.match(calls[1].sql, /SELECT id,status,charge_minor,created_at FROM orders/);
});

test("Free Fire service without a verified FF Reseller route is rejected before wallet debit", async () => {
  const serviceId = "00000000-0000-4000-8000-000000000001";
  const { routes, calls, res } = setup({
    responses: [{
      rows: [{ category: "free_fire", provider_service_id: "unknown-provider:123" }],
      rowCount: 1
    }],
    transactionResponses: [
      { rows: [], rowCount: 0 },
      { rows: [{
        id: serviceId, category: "free_fire",
        provider_service_id: "unknown-provider:123",
        min_quantity: 100, max_quantity: 1000,
        price_per_1000_minor: "5000", cost_per_1000_minor: "1000"
      }], rowCount: 1 }
    ]
  });

  const previousFulfilmentFlag = process.env.ORDER_FULFILMENT_ENABLED;
  process.env.ORDER_FULFILMENT_ENABLED = "true";
  try {
    await routes.get("/api/orders")({
      body: { serviceId, target: "123456789", quantity: 100 },
      user: { id: "00000000-0000-4000-8000-000000000002" }
    }, res, error => { throw error; });
  } finally {
    if (previousFulfilmentFlag === undefined) delete process.env.ORDER_FULFILMENT_ENABLED;
    else process.env.ORDER_FULFILMENT_ENABLED = previousFulfilmentFlag;
  }

  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /no verified FF Reseller supplier route/i);
  assert.equal(calls.some(call => /wallet_accounts|wallet_ledger|INSERT INTO orders/i.test(call.sql)), false);
});
