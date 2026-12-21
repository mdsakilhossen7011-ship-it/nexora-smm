"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ffResellerRequest,
  checkFFResellerUid,
  ffProviderStatus,
  createFFWebhookToken,
  isValidFFWebhookToken
} = require("../server/ff-reseller-provider");

test("FF Reseller request sends bearer auth and JSON POST body", async () => {
  let captured;
  const result = await ffResellerRequest("/api/resaleorder", { quantity: 2 }, {
    apiKey: "test-key",
    fetchImpl: async (url, options) => {
      captured = { url, options };
      return { ok: true, status: 200, text: async () => '{"success":true}' };
    }
  });
  assert.deepEqual(result, { success: true });
  assert.equal(captured.url, "https://buildspare.site/api/resaleorder");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers.Authorization, "Bearer test-key");
  assert.equal(captured.options.headers["Content-Type"], "application/json");
  assert.equal(captured.options.body, '{"quantity":2}');
});

test("FF Reseller request fails closed when API key is absent", async () => {
  await assert.rejects(
    ffResellerRequest("/api/checkuid", undefined, { apiKey: "" }),
    error => error.status === 503
  );
});

test("FF Reseller request marks supplier 4xx as a definitive rejection", async () => {
  await assert.rejects(
    ffResellerRequest("/api/resaleorder", { quantity: 1 }, {
      apiKey: "test-key",
      fetchImpl: async () => ({ ok: false, status: 422, text: async () => '{"message":"Invalid package"}' })
    }),
    error => error.providerRejected === true && error.status === 400
  );
});

test("Free Fire UID helper validates the UID and returns the supplier player name", async () => {
  const request = async path => {
    assert.equal(path, "/api/checkuid?uid=12345678");
    return { message: "Player One" };
  };
  assert.equal(await checkFFResellerUid("12345678", request), "Player One");
  await assert.rejects(checkFFResellerUid("12", request), error => error.invalidUid === true);
});

test("FF provider status detects nested completion and failure states", () => {
  assert.equal(ffProviderStatus({ data: { order_status: "delivered" } }), "completed");
  assert.equal(ffProviderStatus([{ result: { status: "rejected" } }]), "failed");
  assert.equal(ffProviderStatus({ message: "queued" }), "processing");
});

test("FF webhook tokens are order-bound and checked with the configured secret", () => {
  const token = createFFWebhookToken("order-123", "test-secret");
  assert.equal(token.length, 64);
  assert.equal(isValidFFWebhookToken("order-123", token, "test-secret"), true);
  assert.equal(isValidFFWebhookToken("order-456", token, "test-secret"), false);
  assert.equal(isValidFFWebhookToken("order-123", "bad-token", "test-secret"), false);
});
