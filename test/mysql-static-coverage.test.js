"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

function staticFiles(source, variableName) {
  const re = new RegExp("const\\s+" + variableName + "\\s*=\\s*new Set\\(\\[([\\s\\S]*?)\\]\\)", "m");
  const match = source.match(re);
  if (!match) throw new Error("Could not find " + variableName + " allowlist");
  return new Set([...match[1].matchAll(/["']([^"']+)["']/g)].map(item => item[1]));
}

test("MySQL runtime retains every original public static asset with admin files still guarded", async () => {
  const root = path.join(__dirname, "..");
  const [postgres, mysql] = await Promise.all([
    fs.readFile(path.join(root, "server/index.js"), "utf8"),
    fs.readFile(path.join(root, "server/mysql-runtime.js"), "utf8")
  ]);
  const originalFiles = staticFiles(postgres, "publicFiles");
  const mysqlFiles = staticFiles(mysql, "publicFiles");
  const missing = [...originalFiles].filter(file => !mysqlFiles.has(file));
  assert.deepEqual(missing, [], "MySQL runtime is missing original public static assets");

  for (const protectedPath of [
    "/admin.html", "/admin.css", "/admin.js",
    "/support-admin", "/support-admin.html", "/support-admin.css", "/support-admin.js"
  ]) {
    assert.ok(mysql.includes('"' + protectedPath + '"') || mysql.includes('"' + protectedPath.slice(1) + '"'),
      "MySQL runtime must guard " + protectedPath);
  }
  for (const route of [
    "/android-app.js",
    "/media/free-fire-character",
    "/media/free-fire-background"
  ]) {
    assert.ok(mysql.includes('"' + route + '"'), "MySQL runtime must preserve " + route);
  }
});
