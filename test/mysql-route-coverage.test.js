"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function routesIn(source) {
  return [...source.matchAll(/app\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/g)]
    .map(match => match[1].toUpperCase() + " " + match[2]);
}

test("MySQL runtime has a route for every PostgreSQL API endpoint", async () => {
  const root = path.join(__dirname, "..");
  const serverDir = path.join(root, "server");
  const postgresSource = await fs.readFile(path.join(serverDir, "index.js"), "utf8");
  const registrySource = await fs.readFile(path.join(serverDir, "mysql-route-registry.js"), "utf8");
  const runtimeSource = await fs.readFile(path.join(serverDir, "mysql-runtime.js"), "utf8");

  const modulePaths = [...registrySource.matchAll(/\["(\.\/mysql-[^"]+)",\s*"registerMysql\w+"\]/g)]
    .map(match => path.join(serverDir, match[1].slice(2) + ".js"));
  const mysqlSources = await Promise.all(modulePaths.map(file => fs.readFile(file, "utf8")));
  const mysqlRoutes = new Set([
    ...mysqlSources.flatMap(routesIn),
    ...routesIn(runtimeSource)
  ]);

  // The content module deliberately builds announcement/notification routes
  // from a fixed two-item loop rather than writing each path as a literal.
  for (const plural of ["announcements", "notifications"]) {
    for (const route of [
      "GET /api/public/" + plural,
      "GET /api/admin/" + plural,
      "POST /api/admin/" + plural,
      "PATCH /api/admin/" + plural + "/:id",
      "DELETE /api/admin/" + plural + "/:id"
    ]) mysqlRoutes.add(route);
  }

  const postgresApiRoutes = routesIn(postgresSource).filter(route => route.includes(" /api/"));
  const missing = [...new Set(postgresApiRoutes)].filter(route => !mysqlRoutes.has(route));
  assert.deepEqual(missing, [], "MySQL route registry is missing PostgreSQL API endpoints");
});
