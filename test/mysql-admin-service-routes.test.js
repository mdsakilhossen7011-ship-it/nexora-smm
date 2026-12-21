"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {registerMysqlAdminServiceRoutes}=require("../server/mysql-admin-service-routes");

function setup(pool){
 const routes=new Map();
 const app={get(p,...h){routes.set("GET "+p,h);},post(p,...h){routes.set("POST "+p,h);},patch(p,...h){routes.set("PATCH "+p,h);},delete(p,...h){routes.set("DELETE "+p,h);}};
 const pass=(_req,_res,next)=>next();
 registerMysqlAdminServiceRoutes(app,{pool,requireAuth:pass,requireAdmin:pass});
 return routes;
}
function response(){return {statusCode:200,body:null,headers:{},status(c){this.statusCode=c;return this;},set(k,v){this.headers[k]=v;return this;},json(b){this.body=b;return this;}};}

test("MySQL admin service module registers every existing admin service endpoint",()=>{
 const routes=setup({async query(){return {rows:[],rowCount:0};}});
 for(const key of ["GET /api/admin/services","POST /api/admin/services","PATCH /api/admin/services/bulk-pricing","PATCH /api/admin/services/bulk-enable","PATCH /api/admin/services/:id","POST /api/admin/services/bulk-update-enabled-quantities","PATCH /api/admin/services/:id/status","DELETE /api/admin/services/:id"])assert.ok(routes.has(key),"missing "+key);
});

test("new MySQL services are disabled by default and validated before insert",async()=>{
 const calls=[];
 const pool={async query(sql,params){calls.push({sql,params});return {rows:[],rowCount:1};}};
 const handler=setup(pool).get("POST /api/admin/services").at(-1);
 const res=response();
 await handler({body:{category:"instagram",name:"Test service",price:12.5,cost:10,minQuantity:1,maxQuantity:100},user:{id:"admin"}},res,e=>{throw e;});
 assert.equal(res.statusCode,201);
 assert.equal(res.body.enabled,false);
 assert.match(calls[0].sql,/VALUES\(\?,\?,\?,\?,\?,\?,\?,\?,\?,FALSE\)/);
 assert.equal(calls[0].params[4],1250);
 assert.equal(calls[0].params[5],1000);
 assert.match(calls[1].sql,/INSERT INTO audit_logs/);
});

test("invalid service quantity range is rejected without database writes",async()=>{
 const pool={async query(){throw new Error("DB must not be called");}};
 const handler=setup(pool).get("POST /api/admin/services").at(-1);
 const res=response();
 await handler({body:{category:"instagram",name:"Test service",price:12,cost:10,minQuantity:10,maxQuantity:2},user:{id:"admin"}},res,e=>{throw e;});
 assert.equal(res.statusCode,400);
 assert.equal(res.body.error,"Maximum quantity must be at least minimum quantity.");
});

test("bulk enable rejects duplicate IDs before transaction",async()=>{
 const pool={async connect(){throw new Error("DB must not be called");}};
 const handler=setup(pool).get("PATCH /api/admin/services/bulk-enable").at(-1);
 const res=response();
 const id="123e4567-e89b-12d3-a456-426614174000";
 await handler({body:{serviceIds:[id,id]},user:{id:"admin"}},res,e=>{throw e;});
 assert.equal(res.statusCode,400);
 assert.equal(res.body.error,"Duplicate service IDs are not allowed.");
});
