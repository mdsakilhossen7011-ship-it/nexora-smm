"use strict";

const { randomUUID } = require("node:crypto");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function registerMysqlSmmCoderAdminRoutes(app, {
  pool, requireAuth, requireAdmin, smmCoderRequest, categoryFor,
  serviceKindFor, selectBalancedServices, apiKey, logger = console
}) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function"
      || typeof smmCoderRequest !== "function" || typeof categoryFor !== "function"
      || typeof serviceKindFor !== "function" || typeof selectBalancedServices !== "function") {
    throw new TypeError("MySQL SMMCoder admin routes require app, pool, auth middleware and supplier helpers.");
  }

  app.get("/api/admin/smmcoder/status", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    if (!apiKey) return res.set("Cache-Control", "no-store").json({
      configured: false, connected: false, message: "SMMCoder API key is missing."
    });
    const [balance, services] = await Promise.all([
      smmCoderRequest("balance"), smmCoderRequest("services")
    ]);
    return res.set("Cache-Control", "no-store").json({
      configured: true, connected: true, balance: Number(balance.balance || 0),
      currency: balance.currency || "USD",
      serviceCount: Array.isArray(services) ? services.length : 0,
      ordersEnabled: process.env.SMM_PROVIDER_ORDERS_ENABLED === "true"
    });
  }));

  app.post("/api/admin/smmcoder/sync", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    if (!apiKey) return res.status(503).json({ error: "SMM_PROVIDER_API_KEY is not configured." });
    const usdToBdt = 130, markupPercent = 10, perPlatformLimit = 200;
    const raw = await smmCoderRequest("services");
    if (!Array.isArray(raw)) return res.status(502).json({ error: "SMMCoder service list response is not a valid array." });

    const client = await pool.connect();
    const imported = [], updated = [], skipped = [], valid = [];
    const counts = { facebook: 0, instagram: 0, tiktok: 0, youtube: 0, telegram: 0 };
    try {
      await client.begin();
      for (const item of raw) {
        const providerId = String(item?.service ?? "").trim();
        const category = categoryFor(item);
        const name = String(item?.name || "").trim().slice(0, 160);
        const rate = Number(item?.rate), min = Number(item?.min), max = Number(item?.max);
        if (!/^\d+$/.test(providerId) || !counts.hasOwnProperty(category) || !name
            || !Number.isFinite(rate) || rate <= 0 || !Number.isSafeInteger(min)
            || !Number.isSafeInteger(max) || min < 1 || max < min) {
          skipped.push({ service: providerId || "unknown", reason: "Unsupported category or invalid supplier rate/quantity" });
          continue;
        }
        valid.push({ ...item, __providerId: providerId, __category: category, __kind: serviceKindFor(item) });
      }

      const selected = selectBalancedServices(valid, perPlatformLimit);
      const selectedIds = new Set(selected.map(item => item.__providerId));
      for (const item of selected) {
        const providerId = item.__providerId, category = item.__category;
        const name = String(item.name || "").trim().slice(0, 160);
        const type = String(item.type || "Default").trim().slice(0, 80);
        const rate = Number(item.rate), min = Number(item.min), max = Number(item.max), kind = item.__kind;
        const costMinor = Math.ceil(rate * usdToBdt * 100);
        const sellingMinor = Math.ceil(costMinor * (1 + markupPercent / 100));
        const refill = item.refill === true, cancel = item.cancel === true;
        const description = [
          String(item.category || category), "Service group: " + kind,
          "Provider type: " + type, "Refill: " + (refill ? "Available" : "Not available"),
          "Cancel: " + (cancel ? "Available" : "Not available"),
          "Supplier rate: $" + rate + " USD per 1,000",
          "USD conversion: ৳130 per USD", "Delivery time: Not provided by SMMCoder API"
        ].join(" · ").slice(0, 2000);
        const existing = await client.query(
          "SELECT id,enabled FROM services WHERE provider_service_id=? LIMIT 1",
          ["smmcoder:" + providerId]
        );
        if (existing.rowCount) {
          await client.query(
            "UPDATE services SET price_per_1000_minor=?,cost_per_1000_minor=?,supplier_rate_usd_per_1000=?,price_usd_minor=?,cost_usd_minor=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",
            [sellingMinor, costMinor, rate, Math.ceil(rate * 100 * 1.1), Math.ceil(rate * 100), existing.rows[0].id]
          );
          updated.push({ id: existing.rows[0].id, providerServiceId: providerId, enabled: existing.rows[0].enabled, kind, rate });
        } else {
          const id = randomUUID();
          await client.query(
            "INSERT INTO services(id,category,name,description,price_per_1000_minor,cost_per_1000_minor,supplier_rate_usd_per_1000,price_usd_minor,cost_usd_minor,supplier_cost_currency,selling_currency,min_quantity,max_quantity,provider_service_id,provider_type,provider_refill,provider_cancel,provider_delivery_time,enabled) VALUES(?,?,?,?,?,?,?,?,?,'USD','USD',?,?,?,?,?,?,NULL,FALSE)",
            [id, category, name, description, sellingMinor, costMinor, rate, Math.ceil(rate * 100 * 1.1), Math.ceil(rate * 100), min, max, "smmcoder:" + providerId, type, refill, cancel]
          );
          imported.push({ id, providerServiceId: providerId, enabled: false, kind, rate });
        }
        counts[category]++;
      }

      for (const item of valid) {
        if (!selectedIds.has(item.__providerId)) skipped.push({
          service: item.__providerId, reason: "Outside the 200-service selection for " + item.__category
        });
      }

      const presentIds = valid.map(item => "smmcoder:" + item.__providerId);
      let missingFromLive = 0;
      if (presentIds.length) {
        const placeholders = presentIds.map(() => "?").join(",");
        const missing = await client.query(
          "SELECT COUNT(*) AS count FROM services WHERE provider_service_id LIKE 'smmcoder:%' AND provider_service_id NOT IN (" + placeholders + ")",
          presentIds
        );
        missingFromLive = Number(missing.rows[0]?.count || 0);
      } else {
        const missing = await client.query("SELECT COUNT(*) AS count FROM services WHERE provider_service_id LIKE 'smmcoder:%'");
        missingFromLive = Number(missing.rows[0]?.count || 0);
      }

      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,details) VALUES(?,?,'smmcoder_services_synced','provider',?)",
        [randomUUID(), req.user.id, JSON.stringify({
          provider: "SMMCODER", imported: imported.length, updated: updated.length,
          skipped: skipped.length, markupPercent, usdToBdt, perPlatformLimit, counts,
          missingFromLive, selection: "balanced service types, lowest supplier rates first",
          existingServiceFieldsPreserved: true, noServicesDisabled: true
        })]
      );
      await client.commit();
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }

    return res.set("Cache-Control", "no-store").json({
      ok: true, total: raw.length, validCount: valid.length,
      importedCount: imported.length, updatedCount: updated.length,
      skippedCount: skipped.length, imported, updated, skipped, counts,
      perPlatformLimit, markupPercent, usdToBdt, enabled: false,
      message: "Selected up to 200 services per platform with a balanced mix; cheapest rates first. Existing services retain their enabled status. Missing services are not disabled or deleted. New services remain disabled for admin review. BDT price = supplier USD rate × ৳130 + 10%."
    });
  }));
}

module.exports = { registerMysqlSmmCoderAdminRoutes, asyncRoute };
