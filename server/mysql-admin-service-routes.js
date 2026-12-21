"use strict";

const { randomUUID } = require("node:crypto");
const { z } = require("zod");

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}
const CATEGORIES = ["facebook","tiktok","instagram","youtube","telegram","free_fire","pubg_mobile","mlbb"];
const SMM_CATEGORIES = ["facebook","instagram","tiktok","youtube","telegram"];

function registerMysqlAdminServiceRoutes(app, { pool, requireAuth, requireAdmin }) {
  if (!app || !pool || typeof requireAuth !== "function" || typeof requireAdmin !== "function") {
    throw new TypeError("MySQL admin service routes require app, pool, requireAuth and requireAdmin.");
  }
  const audit = async (db, actorId, action, entityId, details) => db.query(
    "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?, 'service', ?, ?)",
    [randomUUID(), actorId, action, entityId || null, JSON.stringify(details || {})]
  );

  app.get("/api/admin/services", requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const r = await pool.query(`
      SELECT s.id,s.category,s.name,s.description,s.price_per_1000_minor,s.cost_per_1000_minor,
        s.supplier_rate_usd_per_1000,s.min_quantity,s.max_quantity,s.provider_service_id,s.provider_type,
        s.provider_refill,s.provider_cancel,s.provider_delivery_time,s.enabled,s.created_at,s.updated_at,
        (SELECT COUNT(*) FROM orders o WHERE o.service_id=s.id) AS order_count
      FROM services s
      WHERE s.description IS NULL OR s.description NOT LIKE 'Archived legacy social service.%'
      ORDER BY s.category,s.name
    `);
    res.set("Cache-Control", "no-store").json({ services: r.rows });
  }));

  app.post("/api/admin/services", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const parsed = z.object({
      category:z.enum(CATEGORIES), name:z.string().trim().min(2).max(160),
      description:z.string().trim().max(2000).optional().default(""),
      price:z.number().finite().min(0).max(10000000), cost:z.number().finite().min(0).max(10000000),
      minQuantity:z.number().int().min(1).max(10000000), maxQuantity:z.number().int().min(1).max(10000000),
      providerServiceId:z.string().trim().max(120).optional().default("")
    }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({error:"Check service details and price/quantity limits."});
    const d=parsed.data;
    if(d.maxQuantity<d.minQuantity) return res.status(400).json({error:"Maximum quantity must be at least minimum quantity."});
    const id=randomUUID(), price=Math.round(d.price*100), cost=Math.round(d.cost*100);
    await pool.query(
      "INSERT INTO services(id,category,name,description,price_per_1000_minor,cost_per_1000_minor,min_quantity,max_quantity,provider_service_id,enabled) VALUES(?,?,?,?,?,?,?,?,?,FALSE)",
      [id,d.category,d.name,d.description,price,cost,d.minQuantity,d.maxQuantity,d.providerServiceId||null]
    );
    await audit(pool,req.user.id,"service_created",id,{category:d.category,name:d.name,price_minor:price,cost_minor:cost});
    res.status(201).json({ok:true,id,enabled:false});
  }));

  app.patch("/api/admin/services/bulk-pricing", requireAuth, requireAdmin, asyncRoute(async (req,res) => {
    const parsed=z.object({serviceIds:z.array(z.string().uuid()).min(1).max(500),price:z.number().finite().min(0).max(10000000),cost:z.number().finite().min(0).max(10000000)}).safeParse(req.body);
    if(!parsed.success) return res.status(400).json({error:"Select 1–500 services and enter valid BDT prices."});
    const d=parsed.data, ids=[...new Set(d.serviceIds)];
    if(ids.length!==d.serviceIds.length) return res.status(400).json({error:"Duplicate service IDs are not allowed."});
    const price=Math.round(d.price*100),cost=Math.round(d.cost*100),client=await pool.connect();
    try {
      await client.begin();
      const placeholders=ids.map(()=>"?").join(",");
      const updated=await client.query("UPDATE services SET price_per_1000_minor=?,cost_per_1000_minor=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id IN ("+placeholders+")",[price,cost,...ids]);
      if(updated.rowCount!==ids.length){await client.rollback();return res.status(404).json({error:"Some selected services were not found. No prices were changed; refresh the list and try again."});}
      await audit(client,req.user.id,"services_bulk_pricing_updated",null,{service_ids:ids,count:updated.rowCount,price_per_1000_minor:price,cost_per_1000_minor:cost});
      await client.commit();
      res.json({ok:true,updatedCount:updated.rowCount});
    } catch(e){try{await client.rollback();}catch{}throw e;} finally{client.release();}
  }));

  app.patch("/api/admin/services/bulk-enable", requireAuth, requireAdmin, asyncRoute(async(req,res)=>{
    const parsed=z.object({serviceIds:z.array(z.string().uuid()).min(1).max(200)}).safeParse(req.body);
    if(!parsed.success) return res.status(400).json({error:"Select 1–200 valid services from one category."});
    const ids=[...new Set(parsed.data.serviceIds)];
    if(ids.length!==parsed.data.serviceIds.length) return res.status(400).json({error:"Duplicate service IDs are not allowed."});
    const client=await pool.connect();
    try{
      await client.begin();
      const placeholders=ids.map(()=>"?").join(",");
      const selected=await client.query("SELECT id,category,cost_per_1000_minor FROM services WHERE id IN ("+placeholders+") FOR UPDATE",ids);
      if(selected.rowCount!==ids.length){await client.rollback();return res.status(404).json({error:"Some services were not found. No prices or service statuses were changed; refresh and try again."});}
      const missing=selected.rows.filter(x=>Number(x.cost_per_1000_minor)<=0);
      if(missing.length){await client.rollback();return res.status(400).json({error:missing.length+" selected service(s) have no valid purchase cost. Set/sync their supplier cost first. No services were enabled."});}
      const updated=await client.query("UPDATE services SET price_per_1000_minor=CEIL(cost_per_1000_minor*1.10),enabled=TRUE,updated_at=CURRENT_TIMESTAMP(3) WHERE id IN ("+placeholders+")",ids);
      const counts={}; for(const x of selected.rows) counts[x.category]=(counts[x.category]||0)+1;
      await audit(client,req.user.id,"services_bulk_enabled",null,{service_ids:ids,count:updated.rowCount,category_counts:counts,markup_percent:10,auto_pricing:true});
      await client.commit();
      res.json({ok:true,enabledCount:updated.rowCount,counts,markupPercent:10,autoPricedCount:updated.rowCount});
    }catch(e){try{await client.rollback();}catch{}throw e;}finally{client.release();}
  }));

  app.patch("/api/admin/services/:id", requireAuth, requireAdmin, asyncRoute(async(req,res)=>{
    const parsed=z.object({category:z.enum(CATEGORIES),name:z.string().trim().min(2).max(160),description:z.string().trim().max(2000),price:z.number().finite().min(0).max(10000000),cost:z.number().finite().min(0).max(10000000),minQuantity:z.number().int().min(1).max(10000000),maxQuantity:z.number().int().min(1).max(10000000),providerServiceId:z.string().trim().max(120)}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:"Invalid service details."});
    const d=parsed.data;
    if(d.maxQuantity<d.minQuantity)return res.status(400).json({error:"Maximum quantity must be at least minimum quantity."});
    const r=await pool.query("UPDATE services SET category=?,name=?,description=?,price_per_1000_minor=?,cost_per_1000_minor=?,min_quantity=?,max_quantity=?,provider_service_id=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",[d.category,d.name,d.description,Math.round(d.price*100),Math.round(d.cost*100),d.minQuantity,d.maxQuantity,d.providerServiceId||null,req.params.id]);
    if(r.rowCount!==1)return res.status(404).json({error:"Service not found."});
    await audit(pool,req.user.id,"service_updated",req.params.id,{category:d.category,name:d.name,price:d.price,cost:d.cost});
    res.json({ok:true});
  }));

  app.post("/api/admin/services/bulk-update-enabled-quantities", requireAuth, requireAdmin, asyncRoute(async(req,res)=>{
    const parsed=z.object({minQuantity:z.number().int().min(1).max(10000000),maxQuantity:z.number().int().min(1).max(10000000)}).safeParse(req.body);
    if(!parsed.success||parsed.data.minQuantity>parsed.data.maxQuantity)return res.status(400).json({error:"Enter valid integer quantity limits; minimum must not exceed maximum."});
    const {minQuantity,maxQuantity}=parsed.data,client=await pool.connect();
    try{
      await client.begin();
      const placeholders=SMM_CATEGORIES.map(()=>"?").join(",");
      const updated=await client.query("UPDATE services SET min_quantity=?,max_quantity=?,updated_at=CURRENT_TIMESTAMP(3) WHERE enabled=TRUE AND category IN ("+placeholders+")",[minQuantity,maxQuantity,...SMM_CATEGORIES]);
      const counts={facebook:0,instagram:0,tiktok:0,youtube:0,telegram:0};
      const rows=await client.query("SELECT category,COUNT(*) AS count FROM services WHERE enabled=TRUE AND category IN ("+placeholders+") GROUP BY category",SMM_CATEGORIES);
      for(const row of rows.rows)counts[row.category]=Number(row.count);
      await audit(client,req.user.id,"enabled_smm_service_quantities_bulk_updated",null,{min_quantity:minQuantity,max_quantity:maxQuantity,count:updated.rowCount,counts});
      await client.commit();
      res.json({ok:true,updatedCount:updated.rowCount,counts,minQuantity,maxQuantity});
    }catch(e){try{await client.rollback();}catch{}throw e;}finally{client.release();}
  }));

  app.patch("/api/admin/services/:id/status", requireAuth, requireAdmin, asyncRoute(async(req,res)=>{
    const parsed=z.object({enabled:z.boolean()}).safeParse(req.body);
    if(!parsed.success)return res.status(400).json({error:"Invalid service status."});
    const r=await pool.query("UPDATE services SET enabled=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",[parsed.data.enabled,req.params.id]);
    if(r.rowCount!==1)return res.status(404).json({error:"Service not found."});
    await audit(pool,req.user.id,parsed.data.enabled?"service_enabled":"service_disabled",req.params.id,{enabled:parsed.data.enabled});
    res.json({ok:true,enabled:parsed.data.enabled});
  }));

  app.delete("/api/admin/services/:id", requireAuth, requireAdmin, asyncRoute(async(req,res)=>{
    const r=await pool.query("DELETE s FROM services s WHERE s.id=? AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.service_id=s.id)",[req.params.id]);
    if(r.rowCount!==1)return res.status(409).json({error:"Service not found or already used by an order. Disable it instead of deleting."});
    await audit(pool,req.user.id,"service_deleted",req.params.id,{});
    res.json({ok:true});
  }));
}

module.exports={registerMysqlAdminServiceRoutes,asyncRoute};
