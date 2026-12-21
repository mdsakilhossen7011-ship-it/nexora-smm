"use strict";

const crypto = require("node:crypto");

async function ffResellerRequest(path, body, options = {}) {
  const key = options.apiKey === undefined ? process.env.FF_RESELLER_API_KEY : options.apiKey;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (!key) {
    throw Object.assign(new Error("FF_RESELLER_API_KEY is not configured."), { status: 503 });
  }
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  let response;
  try {
    response = await fetchImpl("https://buildspare.site" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + key,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000)
    });
  } catch {
    throw Object.assign(
      new Error("FF Reseller did not respond. Check order status before retrying."),
      { status: 502, uncertain: true }
    );
  }

  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { data = { message: raw.slice(0, 500) }; }

  if (!response.ok) {
    throw Object.assign(
      new Error(data?.message || data?.error || ("FF Reseller HTTP " + response.status)),
      {
        status: response.status >= 500 ? 502 : 400,
        provider: data,
        providerRejected: response.status >= 400 && response.status < 500,
        uncertain: response.status >= 500
      }
    );
  }
  const message = String(typeof data === "string" ? data : (data?.message || data?.error || ""));
  if (/insufficient balance|stock is not available|package not found|unauthorized|invalid/i.test(message)) {
    throw Object.assign(new Error(message), { status: 400, provider: data, providerRejected: true });
  }
  return data;
}

async function checkFFResellerUid(uid, request = ffResellerRequest) {
  const value = String(uid || "").trim();
  if (!/^[0-9]{6,12}$/.test(value)) {
    throw Object.assign(new Error("Enter a valid 6–12 digit Free Fire Player UID."), { invalidUid: true, status: 400 });
  }
  try {
    const data = await request("/api/checkuid?uid=" + encodeURIComponent(value));
    const playerName = String(data?.message || "").trim();
    if (!playerName || /uid invalid|invalid uid/i.test(playerName)) {
      throw Object.assign(new Error("Invalid Free Fire UID."), { invalidUid: true, status: 400 });
    }
    return playerName;
  } catch (error) {
    if (error.invalidUid) throw error;
    if (error.providerRejected && /uid invalid|invalid uid|player not found/i.test(String(error.message || ""))) {
      throw Object.assign(new Error("Invalid Free Fire UID."), { invalidUid: true, status: 400 });
    }
    throw error;
  }
}

function ffProviderStatus(data) {
  const terminalComplete = new Set(["success", "successful", "completed", "complete", "delivered", "done"]);
  const terminalFailed = new Set(["failed", "failure", "error", "cancelled", "canceled", "rejected"]);
  const queue = [{ value: data, depth: 0 }];
  const seen = new Set();
  const statuses = [];
  while (queue.length) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== "object" || depth > 6 || seen.has(value)) continue;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, depth: depth + 1 });
      continue;
    }
    for (const [key, child] of Object.entries(value)) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z]/g, "");
      if (["status", "orderstatus", "deliverystatus", "fulfilmentstatus", "fulfillmentstatus"].includes(normalizedKey)
          && typeof child === "string" && child.trim()) statuses.push(child.trim().toLowerCase());
      if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
    }
  }
  if (statuses.some(value => terminalFailed.has(value))) return "failed";
  if (statuses.some(value => terminalComplete.has(value))) return "completed";
  return "processing";
}

function createFFWebhookToken(orderId, secret = process.env.FF_RESELLER_API_KEY) {
  if (!secret) throw new Error("FF_RESELLER_API_KEY is not configured.");
  return crypto.createHmac("sha256", secret)
    .update("ff-reseller-webhook:" + orderId)
    .digest("hex");
}

function isValidFFWebhookToken(orderId, provided, secret = process.env.FF_RESELLER_API_KEY) {
  if (typeof provided !== "string" || !/^[a-f0-9]{64}$/i.test(provided) || !secret) return false;
  const expected = Buffer.from(createFFWebhookToken(orderId, secret), "hex");
  const actual = Buffer.from(provided, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

module.exports = {
  ffResellerRequest,
  checkFFResellerUid,
  ffProviderStatus,
  createFFWebhookToken,
  isValidFFWebhookToken
};
