"use strict";

const { randomUUID } = require("node:crypto");

const STATUSES = ["open", "in_progress", "answered", "resolved", "closed"];
const MAX_IMAGE_BYTES = 200 * 1024;

function decodeSupportImages(items) {
  return items.map((value) => {
    if (typeof value !== "string" || value.length > 280000) throw new Error("Each image must be 200 KB or smaller after compression.");
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match) throw new Error("Only valid JPG, PNG or WEBP images are allowed.");
    const mime = match[1], encoded = match[2], data = Buffer.from(encoded, "base64");
    if (!data.length || data.length > MAX_IMAGE_BYTES || data.toString("base64") !== encoded) throw new Error("Each image must be 200 KB or smaller.");
    const jpeg = mime === "image/jpeg" && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    const png = mime === "image/png" && data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const webp = mime === "image/webp" && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP";
    if (!jpeg && !png && !webp) throw new Error("Image content does not match its file type.");
    return { mime, data };
  });
}

function registerMysqlSupportRoutes(app, {
  pool,
  requireAuth = (_req, _res, next) => next(),
  requireAdmin = (_req, _res, next) => next(),
  asyncRoute = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next)
} = {}) {
  if (!app || !pool || typeof pool.query !== "function" || typeof pool.getConnection !== "function") {
    throw new TypeError("MySQL support routes require an Express app and a transactional MySQL pool.");
  }

  async function audit(actorId, action, ticketId, details) {
    await pool.query(
      "INSERT INTO audit_logs(id,actor_id,action,entity_type,entity_id,details) VALUES(?,?,?,?,?,?)",
      [randomUUID(), actorId, action, "support_ticket", ticketId, JSON.stringify(details || {})]
    );
  }

  async function saveImages(connection, messageId, images) {
    for (const image of images) {
      const id = randomUUID();
      await connection.query(
        "INSERT INTO support_attachments(id,message_id,public_id,secure_url,format,bytes,mime_type,data) VALUES(?,?,?,?,?,?,?,?)",
        [id, messageId, id, "/api/support/attachments/" + id, "image", image.data.length, image.mime, image.data]
      );
    }
  }

  async function cleanupExpiredMessages() {
    const result = await pool.query("DELETE FROM ticket_messages WHERE created_at <= DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR)");
    return result.rowCount;
  }

  app.get("/api/support/tickets", requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      "SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,(SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id=t.id) AS message_count,(SELECT message FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY m.created_at DESC LIMIT 1) AS last_message FROM support_tickets t WHERE t.user_id=? ORDER BY t.updated_at DESC LIMIT 100",
      [req.user.id]
    );
    return res.json({ tickets: result.rows });
  }));

  app.post("/api/support/tickets", requireAuth, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const subject = typeof body.subject === "string" ? body.subject.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const uploads = body.uploads === undefined ? [] : body.uploads;
    if (subject.length < 4 || subject.length > 180 || message.length < 2 || message.length > 5000 || !Array.isArray(uploads) || uploads.length > 4) {
      return res.status(400).json({ error: "Enter a subject, a message and up to four compressed images." });
    }
    let images;
    try { images = decodeSupportImages(uploads); } catch (error) { return res.status(400).json({ error: error.message }); }
    const connection = await pool.getConnection();
    const ticketId = randomUUID(), messageId = randomUUID();
    try {
      await connection.beginTransaction();
      await connection.query(
        "INSERT INTO support_tickets(id,user_id,subject,status) VALUES(?,?,?,'open')",
        [ticketId, req.user.id, subject]
      );
      await connection.query(
        "INSERT INTO ticket_messages(id,ticket_id,sender_id,message) VALUES(?,?,?,?)",
        [messageId, ticketId, req.user.id, message]
      );
      if (images.length) await saveImages(connection, messageId, images);
      await connection.commit();
      return res.status(201).json({ ticket: { id: ticketId, subject, status: "open" } });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }));

  app.get("/api/support/tickets/:id/messages", requireAuth, asyncRoute(async (req, res) => {
    await cleanupExpiredMessages();
    const ticket = await pool.query("SELECT id,user_id FROM support_tickets WHERE id=? LIMIT 1", [req.params.id]);
    if (!ticket.rowCount) return res.status(404).json({ error: "Ticket not found." });
    if (ticket.rows[0].user_id !== req.user.id && req.user.role !== "admin") return res.status(403).json({ error: "You cannot view this ticket." });
    const result = await pool.query(
      "SELECT m.id,m.message,m.created_at,m.sender_id,u.username,u.full_name,u.role,COALESCE((SELECT JSON_ARRAYAGG(JSON_OBJECT('url',CASE WHEN a.data IS NOT NULL THEN CONCAT('/api/support/attachments/',a.id) ELSE a.secure_url END,'format',a.format,'bytes',a.bytes)) FROM support_attachments a WHERE a.message_id=m.id),JSON_ARRAY()) AS attachments FROM ticket_messages m JOIN users u ON u.id=m.sender_id WHERE m.ticket_id=? ORDER BY m.created_at ASC",
      [req.params.id]
    );
    return res.json({ messages: result.rows });
  }));

  app.post("/api/support/tickets/:id/messages", requireAuth, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const message = typeof body.message === "string" ? body.message.trim() : "";
    const uploads = body.uploads === undefined ? [] : body.uploads;
    if (message.length > 5000 || !Array.isArray(uploads) || uploads.length > 4 || (!message && !uploads.length)) {
      return res.status(400).json({ error: "Send a message or attach up to four compressed images." });
    }
    let images;
    try { images = decodeSupportImages(uploads); } catch (error) { return res.status(400).json({ error: error.message }); }
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const ticket = await connection.query("SELECT id,user_id,status FROM support_tickets WHERE id=? FOR UPDATE", [req.params.id]);
      if (!ticket.rowCount) {
        await connection.rollback();
        return res.status(404).json({ error: "Ticket not found." });
      }
      if (ticket.rows[0].user_id !== req.user.id && req.user.role !== "admin") {
        await connection.rollback();
        return res.status(403).json({ error: "You cannot reply to this ticket." });
      }
      if (ticket.rows[0].status === "closed") {
        await connection.rollback();
        return res.status(409).json({ error: "This ticket is closed." });
      }
      const messageId = randomUUID();
      await connection.query(
        "INSERT INTO ticket_messages(id,ticket_id,sender_id,message) VALUES(?,?,?,?)",
        [messageId, req.params.id, req.user.id, message || "[Image attachment]"]
      );
      if (images.length) await saveImages(connection, messageId, images);
      const nextStatus = req.user.role === "admin" ? "answered" : "open";
      await connection.query("UPDATE support_tickets SET status=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?", [nextStatus, req.params.id]);
      await connection.commit();
      return res.status(201).json({ ok: true, status: nextStatus });
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally { connection.release(); }
  }));

  app.get("/api/support/attachments/:id", requireAuth, asyncRoute(async (req, res) => {
    const found = await pool.query(
      "SELECT a.data,a.mime_type,t.user_id FROM support_attachments a JOIN ticket_messages m ON m.id=a.message_id JOIN support_tickets t ON t.id=m.ticket_id WHERE a.id=? LIMIT 1",
      [req.params.id]
    );
    if (!found.rowCount || !found.rows[0].data) return res.status(404).json({ error: "Image not found." });
    if (found.rows[0].user_id !== req.user.id && req.user.role !== "admin") return res.status(403).json({ error: "You cannot view this image." });
    const data = found.rows[0].data;
    res.set({
      "Content-Type": found.rows[0].mime_type,
      "Content-Length": String(data.length),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": "inline"
    });
    return res.send(data);
  }));

  app.get("/api/admin/support/tickets", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const search = String(req.query.search || "").trim().slice(0, 100);
    const term = search ? "%" + search + "%" : null;
    const result = await pool.query(
      "SELECT t.id,t.subject,t.status,t.created_at,t.updated_at,u.id AS user_id,u.full_name,u.username,u.email,(SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id=t.id) AS message_count,(SELECT message FROM ticket_messages m WHERE m.ticket_id=t.id ORDER BY m.created_at DESC LIMIT 1) AS last_message FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE (? IS NULL OR t.status=?) AND (? IS NULL OR t.subject LIKE ? OR u.full_name LIKE ? OR u.username LIKE ? OR u.email LIKE ? OR t.id LIKE ?) ORDER BY CASE WHEN t.status IN ('open','in_progress') THEN 0 ELSE 1 END,t.updated_at DESC LIMIT 250",
      [status, status, term, term, term, term, term, term]
    );
    return res.json({ tickets: result.rows });
  }));

  app.patch("/api/admin/support/tickets/:id/status", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const status = req.body && req.body.status;
    if (!STATUSES.includes(status)) return res.status(400).json({ error: "Invalid ticket status." });
    const result = await pool.query(
      "UPDATE support_tickets SET status=?,updated_at=CURRENT_TIMESTAMP(3) WHERE id=?",
      [status, req.params.id]
    );
    if (!result.rowCount) return res.status(404).json({ error: "Ticket not found." });
    await audit(req.user.id, "support_ticket_status_changed", req.params.id, { status });
    return res.json({ ok: true, status });
  }));

  return { routesRegistered: true, statuses: STATUSES.slice() };
}

module.exports = { registerMysqlSupportRoutes, decodeSupportImages };
