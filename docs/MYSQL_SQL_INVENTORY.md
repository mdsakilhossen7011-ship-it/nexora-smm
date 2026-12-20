# NEXORA MySQL SQL conversion inventory (static first pass)

Branch: `mysql-migration`
Source: `server/index.js`
Generated from a line-oriented scan; this is a triage index, not a SQL parser or proof of full coverage.

## How to use this inventory

Convert one route/transaction group at a time. Preserve transaction boundaries, row locks, duplicate handling, and returned IDs. Do not globally replace PostgreSQL placeholders or syntax. Review the full surrounding function before changing any query.

## Static call-site findings

- **RETURNING:** 34 query-call lines
- **FOR UPDATE:** 14 query-call lines
- **ON CONFLICT:** 12 query-call lines
- **PG casts:** 62 query-call lines
- **ILIKE:** 3 query-call lines
- **PG interval:** 6 query-call lines
- **regex operator:** 1 query-call lines
- **BYTEA:** 1 query-call lines
- **JSONB:** 35 query-call lines
- **gen_random_uuid:** 9 query-call lines

Total query-call lines in source: 397

## Query lines requiring manual review

- `server/index.js:167` — PG interval
  `const result = await pool.query("DELETE FROM ticket_messages WHERE created_at <= NOW() - INTERVAL '1 hour'");`
- `server/index.js:199` — RETURNING
  `const inserted=await client.query("INSERT INTO services(category,name,description,price_per_1000_minor,cost_per_1000_minor,min_quantity,max_quantity,provider_service_id,enabled) VALUES('free_fire',$1,$2,$3,$4,$5,$5,$6,FALSE) RETURNING id",[`
- `server/index.js:202` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'ff_reseller_catalogue_imported','service',$2::jsonb)",[req.user.id,JSON.stringify({imported:imported.length,skipped:skipped.length,total:catalog.leng`
- `server/index.js:248` — FOR UPDATE
  `const existing = await client.query("SELECT id,full_name,username,email,phone,role,status,created_at FROM users WHERE lower(email)=lower($1) FOR UPDATE", [email]);`
- `server/index.js:276` — PG interval
  `await client.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '7 days')", [user.id,hashToken(raw)]);`
- `server/index.js:313` — PG interval
  `await client.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '7 days')",[user.rows[0].id,hashToken(raw)]);`
- `server/index.js:331` — PG interval
  `await pool.query("INSERT INTO sessions(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '7 days')",[found.rows[0].id,hashToken(raw)]);`
- `server/index.js:351` — PG casts, JSONB
  `try{await client.query("BEGIN");await client.query("UPDATE user_api_keys SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL",[req.user.id]);await client.query("INSERT INTO user_api_keys(user_id,key_hash,key_prefix) VALUES($1,$2,$3`
- `server/index.js:368` — RETURNING
  `const updated=await pool.query("UPDATE users SET full_name=$1,phone=$2 WHERE id=$3 RETURNING id,full_name,username,email,phone,role,created_at",[parsed.data.fullName,phone,req.user.id]);`
- `server/index.js:382` — PG interval
  `const result=await pool.query("SELECT s.name AS service_name,o.created_at FROM orders o JOIN services s ON s.id=o.service_id WHERE s.category='free_fire' AND o.status='completed' AND o.created_at>NOW()-INTERVAL '24 hours' ORDER BY o.created`
- `server/index.js:389` — ON CONFLICT
  `await client.query("INSERT INTO wallet_accounts(user_id,balance_usd_minor) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",[userId,usdBalance]);`
- `server/index.js:390` — ON CONFLICT
  `await client.query("INSERT INTO commission_accounts(user_id,balance_usd_minor) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",[userId,usdBalance]);`
- `server/index.js:408` — RETURNING
  `const updated=await client.query("UPDATE orders SET status='refunded',updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status='processing' RETURNING charge_minor,charge_usd_minor,usd_to_bdt_rate_applied",[orderId,userId]);`
- `server/index.js:430` — PG casts, PG interval, JSONB
  `await pool.query("INSERT INTO ff_reseller_webhook_events(order_id,provider_order_id,status,payload) SELECT $1,$2,'completed',$3::jsonb WHERE NOT EXISTS (SELECT 1 FROM ff_reseller_webhook_events WHERE order_id=$1 AND status='completed' AND c`
- `server/index.js:467` — PG casts, JSONB
  `await pool.query("INSERT INTO ff_reseller_webhook_events(order_id,provider_order_id,status,payload) VALUES($1,$2,$3,$4::jsonb)",[order.id,orderId,status,JSON.stringify(callbackPayload)]);`
- `server/index.js:486` — RETURNING
  `const created=await pool.query("INSERT INTO real_ads_orders(user_id,video_url,budget_bdt,note,status) VALUES($1,$2,$3,$4,'pending') RETURNING id,video_url,budget_bdt,note,status,created_at",[req.user.id,video.toString(),parsed.data.budgetBd`
- `server/index.js:564` — RETURNING
  `const updated=await client.query("UPDATE orders SET status='refunded',updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status='processing' RETURNING charge_minor,charge_usd_minor,usd_to_bdt_rate_applied",[orderId,userId]);`
- `server/index.js:582` — RETURNING
  `const completed=await client.query("UPDATE orders SET status='completed',provider_remains=0,updated_at=NOW() WHERE id=$1 AND user_id=$2 AND status='processing' RETURNING id",[orderId,userId]);`
- `server/index.js:589` — FOR UPDATE
  `const order=await client.query("SELECT charge_minor,charge_usd_minor,usd_to_bdt_rate_applied,quantity FROM orders WHERE id=$1 AND user_id=$2 AND status='processing' FOR UPDATE",[orderId,userId]);`
- `server/index.js:620` — FOR UPDATE
  `const svc=await client.query("SELECT * FROM services WHERE id=$1 AND enabled=true FOR UPDATE",[parsed.data.serviceId]);`
- `server/index.js:665` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'order',$3,$4::jsonb)",[req.user.id,isFFReseller?"ff_reseller_order_queued":"order_submitted",orderId,JSON.stringify({provider:isFFResell`
- `server/index.js:707` — RETURNING, PG casts
  `const completed=await completionClient.query("UPDATE orders SET target=CASE WHEN $2::text IS NULL THEN target ELSE $2 END,status='completed',updated_at=NOW() WHERE id=$1 AND status='processing' RETURNING id",[orderId,voucherPayload?"UNIPIN `
- `server/index.js:767` — ON CONFLICT, PG casts, JSONB
  `app.put("/api/admin/money-limits",requireAuth,requireAdmin,asyncRoute(async(req,res)=>{const parsed=z.object({minimumDeposit:z.number().int().min(1).max(50000),minimumWithdrawal:z.number().int().min(1).max(50000)}).safeParse(req.body);if(!p`
- `server/index.js:769` — ON CONFLICT, PG casts, JSONB
  `app.put("/api/admin/payment-settings",requireAuth,requireAdmin,asyncRoute(async(req,res)=>{const item=z.object({number:z.string().trim().max(20).default(""),type:z.enum(["personal","merchant"]).default("personal")});const parsed=z.object({s`
- `server/index.js:772` — ON CONFLICT
  `app.put("/api/admin/crypto-payment-settings",requireAuth,requireAdmin,asyncRoute(async(req,res)=>{const parsed=z.object({bep20_address:z.string().trim().max(120).default(""),binance_pay_id:z.string().trim().max(80).default(""),usdt_bdt_rate`
- `server/index.js:796` — RETURNING
  `const saved=await client.query("INSERT INTO money_requests(user_id,request_type,method,amount_minor,trx_id,account_number,crypto_amount,conversion_rate,amount_currency,credited_usd_minor,usd_to_bdt_rate_applied) VALUES($1,'deposit',$2,$3,$4`
- `server/index.js:812` — FOR UPDATE
  `const wallet=await client.query("SELECT balance_minor,balance_usd_minor FROM commission_accounts WHERE user_id=$1 FOR UPDATE",[req.user.id]);`
- `server/index.js:817` — RETURNING
  `const r=await client.query("INSERT INTO money_requests(user_id,request_type,method,amount_minor,account_number,amount_currency,debited_usd_minor,usd_to_bdt_rate_applied) VALUES($1,'withdrawal',$2,$3,$4,'BDT',$5,$6) RETURNING id,status,creat`
- `server/index.js:830` — FOR UPDATE
  `const found=await client.query("SELECT * FROM money_requests WHERE id=$1 FOR UPDATE",[req.params.id]);`
- `server/index.js:838` — FOR UPDATE
  `const wallet=await client.query("SELECT balance_usd_minor FROM wallet_accounts WHERE user_id=$1 FOR UPDATE",[m.user_id]);`
- `server/index.js:853` — FOR UPDATE
  `const account=await client.query("SELECT balance_usd_minor FROM commission_accounts WHERE user_id=$1 FOR UPDATE",[m.user_id]);`
- `server/index.js:859` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'money_request',$3,$4::jsonb)",[req.user.id,"money_request_"+parsed.data.decision,m.id,JSON.stringify({request_type:m.request_type,amount`
- `server/index.js:880` — PG casts
  `const user=await pool.query("SELECT u.id,u.full_name,u.username,u.email,u.phone,u.status,u.role,u.created_at,w.balance_minor,w.balance_usd_minor,w.total_spent_minor,w.total_spent_usd_minor,ca.balance_minor AS commission_balance_minor,ca.bal`
- `server/index.js:892` — FOR UPDATE
  `const user=await client.query("SELECT id FROM users WHERE id=$1 AND role='user' FOR UPDATE",[req.params.id]);`
- `server/index.js:894` — FOR UPDATE
  `const wallet=await client.query("SELECT balance_minor,balance_usd_minor FROM wallet_accounts WHERE user_id=$1 FOR UPDATE",[req.params.id]);`
- `server/index.js:912` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'user_balance_adjusted','user',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({amount_minor:amountMinor.toString(),reason:parsed.d`
- `server/index.js:923` — RETURNING
  `const updated=await client.query("UPDATE users SET status=$1,updated_at=NOW() WHERE id=$2 AND role='user' RETURNING id,status",[parsed.data.status,req.params.id]);`
- `server/index.js:926` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'user',$3,$4::jsonb)",[req.user.id,"user_"+parsed.data.status,req.params.id,JSON.stringify({status:parsed.data.status})]);`
- `server/index.js:936` — PG casts, ILIKE
  `const result=await pool.query("SELECT r.id,r.video_url,r.budget_bdt,r.note,r.status,r.admin_note,r.created_at,r.updated_at,u.full_name,u.username,u.email,u.phone FROM real_ads_orders r JOIN users u ON u.id=r.user_id WHERE ($1::text IS NULL `
- `server/index.js:942` — RETURNING
  `const updated=await pool.query("UPDATE real_ads_orders SET status=$1,admin_note=$2,updated_at=NOW() WHERE id=$3 RETURNING id,status,admin_note,updated_at",[parsed.data.status,parsed.data.adminNote,req.params.id]);`
- `server/index.js:944` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'real_ads_order',$3,$4::jsonb)",[req.user.id,"real_ads_"+parsed.data.status,req.params.id,JSON.stringify({status:parsed.data.status,adminNo`
- `server/index.js:982` — FOR UPDATE
  `const found=await client.query("SELECT o.id,o.user_id,o.status,o.provider_order_id,s.provider_service_id FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=$1 FOR UPDATE OF o",[req.params.id]);`
- `server/index.js:987` — RETURNING
  `const updated=await client.query("UPDATE orders SET status='completed',updated_at=NOW() WHERE id=$1 AND status='processing' RETURNING id",[order.id]);`
- `server/index.js:989` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'ff_reseller_delivery_customer_confirmed','order',$2,$3::jsonb)",[req.user.id,order.id,JSON.stringify({provider_order_id:order.provider_orde`
- `server/index.js:1001` — FOR UPDATE
  `const found=await client.query("SELECT o.id,o.user_id,o.charge_minor,o.charge_usd_minor,o.usd_to_bdt_rate_applied,o.status,s.category FROM orders o JOIN services s ON s.id=o.service_id WHERE o.id=$1 FOR UPDATE OF o",[req.params.id]);`
- `server/index.js:1014` — RETURNING
  `const updated=await client.query("UPDATE orders SET status=$1,updated_at=NOW() WHERE id=$2 AND status=$3 RETURNING id,status", [parsed.data.status,o.id,o.status]);`
- `server/index.js:1016` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'order',$3,$4::jsonb)",[req.user.id,parsed.data.status==="completed"?"social_order_marked_completed":"social_order_rejected_refunded",o.i`
- `server/index.js:1028` — FOR UPDATE
  `const found=await client.query("SELECT id,user_id,charge_minor,charge_usd_minor,usd_to_bdt_rate_applied,status FROM orders WHERE id=$1 FOR UPDATE",[req.params.id]);`
- `server/index.js:1038` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'order_canceled_refunded','order',$2,$3::jsonb)",[req.user.id,o.id,JSON.stringify({amount_minor:amount.toString(),reason:parsed.data.reason,`
- `server/index.js:1078` — PG casts
  `await client.query("UPDATE services SET price_per_1000_minor=$1,cost_per_1000_minor=$2,supplier_rate_usd_per_1000=$3,price_usd_minor=CEIL($3::numeric*100*1.10)::bigint,cost_usd_minor=CEIL($3::numeric*100)::bigint,updated_at=NOW() WHERE id=$`
- `server/index.js:1081` — RETURNING, PG casts
  `const inserted=await client.query("INSERT INTO services(category,name,description,price_per_1000_minor,cost_per_1000_minor,supplier_rate_usd_per_1000,price_usd_minor,cost_usd_minor,supplier_cost_currency,selling_currency,min_quantity,max_qu`
- `server/index.js:1086` — PG casts
  `const missingFromLive=await client.query("SELECT COUNT(*)::int AS count FROM services WHERE provider_service_id LIKE 'smmcoder:%' AND NOT (split_part(provider_service_id,':',2)=ANY($1::text[]))",[valid.map(item=>item.__providerId)]);`
- `server/index.js:1087` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'smmcoder_services_synced','provider',$2::jsonb)",[req.user.id,JSON.stringify({provider:"SMMCODER",imported:imported.length,updated:updated.length,ski`
- `server/index.js:1093` — PG casts
  `const r=await pool.query("SELECT s.id,s.category,s.name,s.description,s.price_per_1000_minor,s.cost_per_1000_minor,s.supplier_rate_usd_per_1000,s.min_quantity,s.max_quantity,s.provider_service_id,s.provider_type,s.provider_refill,s.provider`
- `server/index.js:1101` — RETURNING
  `const r=await pool.query("INSERT INTO services(category,name,description,price_per_1000_minor,cost_per_1000_minor,min_quantity,max_quantity,provider_service_id,enabled) VALUES($1,$2,$3,$4,$5,$6,$7,$8,FALSE) RETURNING id",[d.category,d.name,`
- `server/index.js:1102` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'service_created','service',$2,$3::jsonb)",[req.user.id,r.rows[0].id,JSON.stringify({category:d.category,name:d.name,price_minor:price,cost_mi`
- `server/index.js:1111` — RETURNING, PG casts
  `const updated=await client.query("UPDATE services SET price_per_1000_minor=$1,cost_per_1000_minor=$2,updated_at=NOW() WHERE id=ANY($3::uuid[]) RETURNING id,name",[price,cost,d.serviceIds]);`
- `server/index.js:1113` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'services_bulk_pricing_updated','service',$2::jsonb)",[req.user.id,JSON.stringify({service_ids:d.serviceIds,count:updated.rowCount,price_per_1000_mino`
- `server/index.js:1128` — FOR UPDATE, PG casts
  `const selected=await client.query("SELECT id,category,cost_per_1000_minor FROM services WHERE id=ANY($1::uuid[]) FOR UPDATE",[serviceIds]);`
- `server/index.js:1132` — RETURNING, PG casts
  `const updated=await client.query("UPDATE services SET price_per_1000_minor=CEIL(cost_per_1000_minor*1.10)::bigint,enabled=TRUE,updated_at=NOW() WHERE id=ANY($1::uuid[]) RETURNING id,category,price_per_1000_minor,cost_per_1000_minor",[servic`
- `server/index.js:1135` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'services_bulk_enabled','service',$2::jsonb)",[req.user.id,JSON.stringify({service_ids:serviceIds,count:updated.rowCount,category_counts:counts,markup`
- `server/index.js:1145` — RETURNING
  `const r=await pool.query("UPDATE services SET category=$1,name=$2,description=$3,price_per_1000_minor=$4,cost_per_1000_minor=$5,min_quantity=$6,max_quantity=$7,provider_service_id=$8,updated_at=NOW() WHERE id=$9 RETURNING id",[d.category,d.`
- `server/index.js:1147` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'service_updated','service',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({category:d.category,name:d.name,price:d.price,cost:d.cos`
- `server/index.js:1158` — RETURNING, PG casts
  `const updated=await client.query("UPDATE services SET min_quantity=$1,max_quantity=$2,updated_at=NOW() WHERE enabled=TRUE AND category=ANY($3::text[]) RETURNING id,category",[minQuantity,maxQuantity,["facebook","instagram","tiktok","youtube`
- `server/index.js:1161` — PG casts, JSONB
  `await client.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'enabled_smm_service_quantities_bulk_updated','service',$2::jsonb)",[req.user.id,JSON.stringify({min_quantity:minQuantity,max_quantity:maxQuantity,cou`
- `server/index.js:1170` — RETURNING
  `const r=await pool.query("UPDATE services SET enabled=$1,updated_at=NOW() WHERE id=$2 RETURNING id,enabled",[parsed.data.enabled,req.params.id]);`
- `server/index.js:1172` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,$2,'service',$3,$4::jsonb)",[req.user.id,parsed.data.enabled?"service_enabled":"service_disabled",req.params.id,JSON.stringify({enabled:parsed`
- `server/index.js:1176` — RETURNING
  `const r=await pool.query("DELETE FROM services s WHERE s.id=$1 AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.service_id=s.id) RETURNING s.id",[req.params.id]);`
- `server/index.js:1178` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'service_deleted','service',$2,'{}'::jsonb)",[req.user.id,req.params.id]);`
- `server/index.js:1182` — PG casts
  `const r=await pool.query("SELECT u.referral_code,(SELECT COUNT(*) FROM users child WHERE child.referred_by=u.id)::int AS referred_count FROM users u WHERE u.id=$1",[req.user.id]);`
- `server/index.js:1186` — PG casts
  `const r=await pool.query("SELECT u.username,COUNT(child.id)::int AS referrals FROM users u LEFT JOIN users child ON child.referred_by=u.id WHERE u.role=$1 GROUP BY u.id,u.username HAVING COUNT(child.id)>0 ORDER BY referrals DESC,u.created_a`
- `server/index.js:1192` — PG casts
  `pool.query("SELECT COUNT(*)::int AS total_users,COUNT(*) FILTER(WHERE referred_by IS NOT NULL)::int AS referred_users,COUNT(DISTINCT referred_by)::int AS active_referrers FROM users WHERE role=$1",["user"]),`
- `server/index.js:1194` — PG casts
  `pool.query("SELECT ref.id,ref.full_name,ref.username,ref.referral_code,COUNT(child.id)::int AS referral_count FROM users ref JOIN users child ON child.referred_by=ref.id WHERE ref.role=$1 GROUP BY ref.id ORDER BY referral_count DESC,ref.cre`
- `server/index.js:1201` — RETURNING, ON CONFLICT
  `const r=await pool.query("INSERT INTO referral_settings(id,commission_percent,enabled,updated_at) VALUES(TRUE,$1,$2,NOW()) ON CONFLICT(id) DO UPDATE SET commission_percent=EXCLUDED.commission_percent,enabled=EXCLUDED.enabled,updated_at=NOW(`
- `server/index.js:1202` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,$2,$3,$4::jsonb)",[req.user.id,"referral_settings_updated","referral_settings",JSON.stringify(parsed.data)]);`
- `server/index.js:1225` — RETURNING
  `const r=await pool.query("INSERT INTO announcements(title,body,active,created_by) VALUES($1,$2,$3,$4) RETURNING id,title,body,active,created_at",[parsed.data.title,parsed.data.body,parsed.data.active,req.user.id]);`
- `server/index.js:1226` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'announcement_created','announcement',$2,$3::jsonb)",[req.user.id,r.rows[0].id,JSON.stringify({title:parsed.data.title,active:parsed.data.acti`
- `server/index.js:1232` — RETURNING
  `const r=await pool.query("UPDATE announcements SET active=$1 WHERE id=$2 RETURNING id,active,title",[parsed.data.active,req.params.id]);`
- `server/index.js:1234` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'announcement_status_changed','announcement',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({active:parsed.data.active})]);`
- `server/index.js:1238` — RETURNING
  `const r=await pool.query("DELETE FROM announcements WHERE id=$1 RETURNING id,title",[req.params.id]);`
- `server/index.js:1240` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'announcement_deleted','announcement',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({title:r.rows[0].title})]);`
- `server/index.js:1256` — RETURNING
  `const r=await pool.query("INSERT INTO notifications(title,body,active,created_by) VALUES($1,$2,$3,$4) RETURNING id,title,body,active,created_at",[parsed.data.title,parsed.data.body,parsed.data.active,req.user.id]);`
- `server/index.js:1257` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'notification_created','notification',$2,$3::jsonb)",[req.user.id,r.rows[0].id,JSON.stringify({title:parsed.data.title,active:parsed.data.acti`
- `server/index.js:1263` — RETURNING
  `const r=await pool.query("UPDATE notifications SET active=$1 WHERE id=$2 RETURNING id,active,title",[parsed.data.active,req.params.id]);`
- `server/index.js:1265` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'notification_status_changed','notification',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({active:parsed.data.active})]);`
- `server/index.js:1269` — RETURNING
  `const r=await pool.query("DELETE FROM notifications WHERE id=$1 RETURNING id,title",[req.params.id]);`
- `server/index.js:1271` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'notification_deleted','notification',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({title:r.rows[0].title})]);`
- `server/index.js:1277` — PG casts, ILIKE
  `const r=await pool.query("SELECT l.id,l.action,l.entity_type,l.entity_id,l.details,l.created_at,u.full_name,u.username,u.email FROM audit_logs l LEFT JOIN users u ON u.id=l.actor_id WHERE ($1::text IS NULL OR l.action ILIKE $1 OR l.entity_t`
- `server/index.js:1286` — PG casts
  `pool.query("SELECT COUNT(*)::int AS accounts,COALESCE(SUM(balance_minor),0)::text AS balance_bdt_minor,COALESCE(SUM(total_spent_minor),0)::text AS spent_bdt_minor FROM wallet_accounts"),`
- `server/index.js:1287` — PG casts
  `pool.query("SELECT COUNT(*)::int AS accounts,COALESCE(SUM(balance_minor),0)::text AS balance_bdt_minor FROM commission_accounts"),`
- `server/index.js:1288` — PG casts
  `pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE enabled=TRUE)::int AS enabled,COUNT(*) FILTER(WHERE enabled=TRUE AND supplier_cost_currency IS NULL)::int AS unclassified_supplier_costs,COUNT(*) FILTER(WHERE enabled=TRUE AND `
- `server/index.js:1289` — PG casts
  `pool.query("SELECT COUNT(*)::int AS total,COUNT(*) FILTER(WHERE status NOT IN ('completed','canceled','refunded'))::int AS unsettled,COUNT(*) FILTER(WHERE status='processing')::int AS processing,COUNT(*) FILTER(WHERE status='pending')::int `
- `server/index.js:1290` — PG casts
  `pool.query("SELECT COUNT(*)::int AS pending_deposits FROM money_requests WHERE status='pending' AND request_type='deposit'"),`
- `server/index.js:1291` — PG casts
  `pool.query("SELECT COUNT(*)::int AS pending_withdrawals FROM money_requests WHERE status='pending' AND request_type='withdrawal'")`
- `server/index.js:1317` — RETURNING
  `const r=await pool.query("UPDATE platform_currency_settings SET usd_to_bdt_rate=$1,updated_at=NOW(),updated_by=$2 WHERE id=TRUE AND migration_state IN ('prepared','dual_write') RETURNING wallet_currency,target_currency,usd_to_bdt_rate,migra`
- `server/index.js:1319` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'platform_usd_exchange_rate_updated','platform_currency_settings',$2::jsonb)",[req.user.id,JSON.stringify({usd_to_bdt_rate:parsed.data.usdToBdtRate})]);`
- `server/index.js:1330` — RETURNING, ON CONFLICT
  `const r=await pool.query("INSERT INTO currency_settings(id,usd_to_bdt_rate,updated_at,updated_by) VALUES(TRUE,$1,NOW(),$2) ON CONFLICT(id) DO UPDATE SET usd_to_bdt_rate=EXCLUDED.usd_to_bdt_rate,updated_at=NOW(),updated_by=EXCLUDED.updated_b`
- `server/index.js:1331` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,details) VALUES($1,'currency_rate_updated','currency_settings',$2::jsonb)",[req.user.id,JSON.stringify({usd_to_bdt_rate:parsed.data.usdToBdtRate})]);`
- `server/index.js:1335` — ON CONFLICT, PG casts, JSONB
  `app.put("/api/admin/maintenance",requireAuth,requireAdmin,asyncRoute(async(req,res)=>{const parsed=z.object({enabled:z.boolean(),message:z.string().trim().max(1000)}).safeParse(req.body);if(!parsed.success)return res.status(400).json({error`
- `server/index.js:1337` — PG casts
  `const counts=await pool.query("SELECT (SELECT COUNT(*)::int FROM users WHERE role='user') AS users,(SELECT COUNT(*)::int FROM orders) AS orders,(SELECT COUNT(*)::int FROM services) AS services,(SELECT COUNT(*)::int FROM money_requests WHERE`
- `server/index.js:1343` — PG casts
  `const r=await pool.query("SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,(SELECT COUNT(*)::int FROM ticket_messages m WHERE m.ticket_id=t.id) AS message_count,(SELECT message FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY `
- `server/index.js:1352` — RETURNING
  `const t=await client.query("INSERT INTO support_tickets(user_id,subject,status) VALUES($1,$2,'open') RETURNING id,subject,status,created_at,updated_at",[req.user.id,parsed.data.subject]);`
- `server/index.js:1353` — RETURNING
  `const inserted=await client.query("INSERT INTO ticket_messages(ticket_id,sender_id,message) VALUES($1,$2,$3) RETURNING id",[t.rows[0].id,req.user.id,parsed.data.message]);`
- `server/index.js:1364` — PG casts
  `const r=await pool.query("SELECT m.id,m.message,m.created_at,m.sender_id,u.username,u.full_name,u.role,COALESCE((SELECT json_agg(json_build_object('url',CASE WHEN a.data IS NOT NULL THEN '/api/support/attachments/'||a.id::text ELSE a.secure`
- `server/index.js:1373` — FOR UPDATE
  `const t=await client.query("SELECT id,user_id,status FROM support_tickets WHERE id=$1 FOR UPDATE",[req.params.id]);`
- `server/index.js:1377` — RETURNING
  `const inserted=await client.query("INSERT INTO ticket_messages(ticket_id,sender_id,message) VALUES($1,$2,$3) RETURNING id",[req.params.id,req.user.id,parsed.data.message]);`
- `server/index.js:1394` — PG casts, ILIKE
  `const r=await pool.query("SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,u.id AS user_id,u.full_name,u.username,u.email,(SELECT COUNT(*)::int FROM ticket_messages m WHERE m.ticket_id=t.id) AS message_count,(SELECT message FROM tic`
- `server/index.js:1400` — RETURNING
  `const r=await pool.query("UPDATE support_tickets SET status=$1,updated_at=NOW() WHERE id=$2 RETURNING id,status",[parsed.data.status,req.params.id]);`
- `server/index.js:1402` — PG casts, JSONB
  `await pool.query("INSERT INTO audit_logs(actor_id,action,entity_type,entity_id,details) VALUES($1,'support_ticket_status_changed','support_ticket',$2,$3::jsonb)",[req.user.id,req.params.id,JSON.stringify({status:parsed.data.status})]);`
- `server/index.js:1441` — PG casts
  `.then(()=>pool.query("UPDATE users SET referral_code=chr(78)||chr(88)||upper(substr(id::text,1,8)||substr(id::text,10,2)) WHERE referral_code IS NULL"))`
- `server/index.js:1448` — ON CONFLICT
  `.then(()=>pool.query("INSERT INTO crypto_payment_settings(id) VALUES(TRUE) ON CONFLICT(id) DO NOTHING"))`
- `server/index.js:1450` — ON CONFLICT
  `.then(()=>pool.query("INSERT INTO money_request_settings(id) VALUES(TRUE) ON CONFLICT(id) DO NOTHING"))`
- `server/index.js:1457` — ON CONFLICT
  `.then(()=>pool.query("INSERT INTO referral_settings(id,commission_percent,enabled) VALUES(TRUE,5.00,FALSE) ON CONFLICT(id) DO NOTHING"))`
- `server/index.js:1458` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS announcements (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),title VARCHAR(180) NOT NULL,body TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE,created_by UUID NOT NULL REFERENCES users(id),`
- `server/index.js:1459` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS notifications (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),title VARCHAR(180) NOT NULL,body TEXT NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE,created_by UUID NOT NULL REFERENCES users(id),`
- `server/index.js:1460` — PG casts, JSONB, gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),actor_id UUID REFERENCES users(id),action VARCHAR(100) NOT NULL,entity_type VARCHAR(60) NOT NULL,entity_id UUID,details JSONB NOT NUL`
- `server/index.js:1461` — PG casts, JSONB, gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS ff_reseller_webhook_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,provider_order_id VARCHAR(120) NOT NULL,status VARCHAR`
- `server/index.js:1463` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS support_tickets (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id),subject VARCHAR(180) NOT NULL,status VARCHAR(16) NOT NULL DEFAULT 'open',created_at T`
- `server/index.js:1464` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS ticket_messages (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,sender_id UUID NOT NULL REFERENCES users(id),message TE`
- `server/index.js:1471` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS real_ads_orders (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,video_url TEXT NOT NULL,budget_bdt INTEGER NOT NULL CHECK(budget_bd`
- `server/index.js:1474` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS support_attachments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),message_id UUID NOT NULL REFERENCES ticket_messages(id) ON DELETE CASCADE,public_id VARCHAR(255) NOT NULL UNIQUE,secure_url `
- `server/index.js:1475` — BYTEA
  `.then(()=>pool.query("ALTER TABLE support_attachments ADD COLUMN IF NOT EXISTS data BYTEA"))`
- `server/index.js:1486` — regex operator
  `.then(()=>pool.query("UPDATE services SET enabled=FALSE,provider_service_id=NULL,supplier_rate_usd_per_1000=0,description='Archived legacy social service. Supplier integration removed; this service is disabled.' WHERE description LIKE 'Impo`
- `server/index.js:1488` — ON CONFLICT
  `.then(()=>pool.query("INSERT INTO currency_settings(id,usd_to_bdt_rate) VALUES(TRUE,0) ON CONFLICT(id) DO NOTHING"))`
- `server/index.js:1494` — gen_random_uuid
  `.then(()=>pool.query("CREATE TABLE IF NOT EXISTS user_api_keys (id UUID PRIMARY KEY DEFAULT gen_random_uuid(),user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,key_hash TEXT NOT NULL UNIQUE,key_prefix VARCHAR(24) NOT NULL,created`

## Limitations

- Multi-line template literals and SQL assembled dynamically may not be fully represented.
- A line may contain more than one query or more than one PostgreSQL feature.
- SQL statements without a PostgreSQL-only keyword still require placeholder, schema, type, result-contract, and transaction review.
- This report does not modify application code or claim that any query has been converted.
