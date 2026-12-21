"use strict";

const { randomUUID } = require("node:crypto");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

const FF_RESELLER_CATALOGUE = [
  ["BD Server","25 Diamonds","25",19.5,25],["BD Server","50 Diamonds","50",33.8,50],
  ["BD Server","Weekly Lite","LITE",35.1,1],["BD Server","Level Up 6","LV6",35.1,1],
  ["BD Server","Level Up 10","LV10",62.4,1],["BD Server","Level Up 15","LV15",62.4,1],
  ["BD Server","Level Up 20","LV20",62.4,1],["BD Server","Level Up 25","LV25",62.4,1],
  ["BD Server","115 Diamonds","115",74.1,115],["BD Server","Level Up 30","LV30",88.4,1],
  ["BD Server","240 Diamonds","240",146.9,240],["BD Server","Weekly","WEEKLY",149.5,1],
  ["BD Server","610 Diamonds","610",371.8,610],["BD Server","Monthly","MONTHLY",734.5,1],
  ["BD Server","1240 Diamonds","1240",741,1240],["BD Server","2530 Diamonds","2530",1487.2,2530],
  ["Indonesia Server","50 Diamonds","INDO50",49.4,50],["Indonesia Server","70 Diamonds","INDO70",68.9,70],
  ["Indonesia Server","140 Diamonds","INDO140",137.8,140],["Indonesia Server","Weekly","INDO_WEEKLY",208,1],
  ["Indonesia Server","355 Diamonds","INDO355",343.2,355],["Indonesia Server","Monthly","INDO_MONTHLY",624,1],
  ["Indonesia Server","720 Diamonds","INDO720",686.4,720],["Indonesia Server","7290 Diamonds","INDO7290",6864,7290],
  ["UniPin Voucher BD","25 Diamond Code","U25",19.5,25],["UniPin Voucher BD","50 Diamond Code","U50",33.8,50],
  ["UniPin Voucher BD","115 Diamond Code","U115",74.1,115],["UniPin Voucher BD","240 Diamond Code","U240",146.9,240],
  ["UniPin Voucher BD","Weekly Code","U161",149.5,1],["UniPin Voucher BD","610 Diamond Code","U610",371.8,610],
  ["UniPin Voucher BD","1240 Diamond Code","U1240",741,1240],["UniPin Voucher BD","2530 Diamond Code","U2530",1487.2,2530]
];

function registerMysqlFFCatalogueRoute(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL FF catalogue route requires app, pool, requireAuth and requireAdmin.");
  }

  app.post("/api/admin/ff-reseller/import-catalogue", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const client = await pool.connect();
    const imported = [], skipped = [];
    try {
      await client.begin();
      for (const [group, label, tag, cost, quantity] of FF_RESELLER_CATALOGUE) {
        const providerId = "ffreseller:" + tag;
        const existing = await client.query(
          "SELECT id FROM services WHERE provider_service_id=? LIMIT 1",
          [providerId]
        );
        if (existing.rowCount) {
          skipped.push({ tag, reason: "Already imported" });
          continue;
        }
        const id = randomUUID();
        const costMinor = Math.round(cost * 100);
        const costPerThousandMinor = Math.ceil(costMinor * 1000 / quantity);
        const name = group + " · " + label;
        const description = "FF Reseller " + group + " package. Supplier tag: " + tag +
          ". Supplier cost: ৳" + cost.toFixed(2) +
          ". Set your customer selling price before enabling this service.";
        await client.query(
          "INSERT INTO services(id,category,name,description,price_per_1000_minor,cost_per_1000_minor,min_quantity,max_quantity,provider_service_id,enabled) VALUES(?,'free_fire',?,?,?,?,?,?,?,FALSE)",
          [id, name, description, costPerThousandMinor, costPerThousandMinor, quantity, quantity, providerId]
        );
        imported.push({ id, group, label, tag, supplierCostBdt: cost });
      }
      await client.query(
        "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,'ff_reseller_catalogue_imported','service',NULL,?)",
        [randomUUID(), req.user.id, JSON.stringify({
          imported: imported.length, skipped: skipped.length, total: FF_RESELLER_CATALOGUE.length
        })]
      );
      await client.commit();
    } catch (error) {
      try { await client.rollback(); } catch {}
      throw error;
    } finally {
      client.release();
    }
    res.json({
      total: FF_RESELLER_CATALOGUE.length,
      importedCount: imported.length,
      skippedCount: skipped.length,
      imported,
      skipped,
      enabled: false,
      message: "Imported disabled. Set customer selling prices and enable each package in Services before customer ordering."
    });
  }));
}

module.exports = { registerMysqlFFCatalogueRoute, FF_RESELLER_CATALOGUE, asyncRoute };
