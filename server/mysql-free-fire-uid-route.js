"use strict";

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createFfUidChecker({ fetchImpl = globalThis.fetch, apiKey = process.env.FF_RESELLER_API_KEY } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  return async function checkFFResellerUid(uid) {
    const value = String(uid || "").trim();
    if (!/^[0-9]{6,12}$/.test(value)) {
      const error = new Error("Enter a valid 6–12 digit Free Fire Player UID.");
      error.invalidUid = true;
      error.status = 400;
      throw error;
    }
    if (!apiKey) {
      const error = new Error("FF_RESELLER_API_KEY is not configured.");
      error.status = 503;
      throw error;
    }
    let response;
    try {
      response = await fetchImpl("https://buildspare.site/api/checkuid?uid=" + encodeURIComponent(value), {
        method: "GET",
        headers: { Authorization: "Bearer " + apiKey, Accept: "application/json" },
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      const error = new Error("FF Reseller did not respond.");
      error.status = 502;
      throw error;
    }
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : {}; } catch { data = { message: raw.slice(0, 500) }; }
    const message = String(data?.message || data?.error || "").trim();
    if (!response.ok) {
      if (response.status >= 400 && response.status < 500 && /uid invalid|invalid uid|player not found/i.test(message)) {
        const error = new Error("Invalid Free Fire UID.");
        error.invalidUid = true;
        error.status = 400;
        throw error;
      }
      const error = new Error(message || ("FF Reseller HTTP " + response.status));
      error.status = response.status >= 500 ? 502 : 400;
      error.providerRejected = response.status >= 400 && response.status < 500;
      throw error;
    }
    if (!message || /uid invalid|invalid uid/i.test(message)) {
      const error = new Error("Invalid Free Fire UID.");
      error.invalidUid = true;
      error.status = 400;
      throw error;
    }
    return message;
  };
}

function registerMysqlFreeFireUidRoute(app, { rateLimit, fetchImpl, apiKey } = {}) {
  if (!app || typeof app.get !== "function" || typeof rateLimit !== "function") {
    throw new TypeError("Free Fire UID route requires an app and rateLimit middleware factory.");
  }
  const checkUid = createFfUidChecker({ fetchImpl, apiKey });
  const limiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 25,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many UID checks. Try again shortly." }
  });
  app.get("/api/free-fire/uid-check", limiter, asyncRoute(async (req, res) => {
    const uid = String(req.query.uid || "").trim();
    try {
      const playerName = await checkUid(uid);
      return res.set("Cache-Control", "no-store").json({ valid: true, uid, playerName });
    } catch (error) {
      if (error.invalidUid) return res.status(422).json({ valid: false, error: "Invalid Free Fire UID." });
      console.warn("Free Fire UID verification failed:", error.message);
      return res.status(error.status === 503 ? 503 : 502).json({
        error: "Could not verify UID right now. Please try again."
      });
    }
  }));
  return { checkUid };
}

module.exports = { createFfUidChecker, registerMysqlFreeFireUidRoute };
