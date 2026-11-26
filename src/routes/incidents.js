const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// List incidents
router.get("/", (req, res) => {
  const status = text(req.query.status, 20);
  const severity = text(req.query.severity, 20);
  const projectId = req.query.project_id ? Number(req.query.project_id) : null;

  let sql = `SELECT i.*, p.name AS project_name
    FROM incidents i LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.user_id = ?`;
  const args = [req.user.id];

  if (status) { sql += " AND i.status = ?"; args.push(status); }
  if (severity) { sql += " AND i.severity = ?"; args.push(severity); }
  if (projectId) { sql += " AND i.project_id = ?"; args.push(projectId); }

  sql += " ORDER BY CASE i.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, i.created_at DESC LIMIT 200";
  res.json({ incidents: db.prepare(sql).all(...args) });
});

// Create incident
router.post("/", (req, res) => {
  const title = text(req.body.title, 200);
  const description = text(req.body.description, 2000);
  const severity = req.body.severity || "medium";
  const source = req.body.source || "manual";
  const projectId = req.body.project_id ? Number(req.body.project_id) : null;
  const deploymentId = req.body.deployment_id ? Number(req.body.deployment_id) : null;
  const pipelineRunId = req.body.pipeline_run_id ? Number(req.body.pipeline_run_id) : null;

  if (title.length < 2) return res.status(400).json({ error: "Incident title must contain at least 2 characters." });
  if (!["critical", "high", "medium", "low"].includes(severity))
    return res.status(400).json({ error: "Invalid severity." });

  const result = db.prepare(`INSERT INTO incidents(user_id, title, description, severity, source, project_id, deployment_id, pipeline_run_id)
    VALUES(?,?,?,?,?,?,?,?)`).run(req.user.id, title, description, severity, source, projectId, deploymentId, pipelineRunId);

  const incident = db.prepare("SELECT * FROM incidents WHERE id=?").get(result.lastInsertRowid);
  logActivity(db, req.user.id, "incident_created", `Created incident: ${title}`, `Severity: ${severity}`, "incident", incident.id);
  res.status(201).json({ incident });
});

// Get incident detail
router.get("/:id", (req, res) => {
  const incident = db.prepare(`SELECT i.*, p.name AS project_name
    FROM incidents i LEFT JOIN projects p ON p.id = i.project_id
    WHERE i.id=? AND i.user_id=?`).get(Number(req.params.id), req.user.id);
  if (!incident) return res.status(404).json({ error: "Incident not found." });

  const notes = db.prepare(`SELECT n.*, u.name AS author_name
    FROM incident_notes n JOIN users u ON u.id = n.user_id
    WHERE n.incident_id = ? ORDER BY n.created_at ASC`).all(incident.id);

  res.json({ incident, notes });
});

// Update incident
router.patch("/:id", (req, res) => {
  const incident = db.prepare("SELECT * FROM incidents WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  if (!incident) return res.status(404).json({ error: "Incident not found." });

  const title = req.body.title !== undefined ? text(req.body.title, 200) : incident.title;
  const description = req.body.description !== undefined ? text(req.body.description, 2000) : incident.description;
  const severity = req.body.severity || incident.severity;
  const status = req.body.status || incident.status;

  if (!["critical", "high", "medium", "low"].includes(severity))
    return res.status(400).json({ error: "Invalid severity." });
  if (!["open", "investigating", "monitoring", "resolved"].includes(status))
    return res.status(400).json({ error: "Invalid status." });

  const resolvedAt = status === "resolved" && incident.status !== "resolved" ? new Date().toISOString() : incident.resolved_at;

  db.prepare(`UPDATE incidents SET title=?, description=?, severity=?, status=?, resolved_at=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
    .run(title, description, severity, status, resolvedAt, incident.id);

  logActivity(db, req.user.id, "incident_updated", `Updated incident: ${title}`, `Status: ${status}`, "incident", incident.id);
  res.json({ incident: db.prepare("SELECT * FROM incidents WHERE id=?").get(incident.id) });
});

// Add note
router.post("/:id/notes", (req, res) => {
  const incident = db.prepare("SELECT * FROM incidents WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  if (!incident) return res.status(404).json({ error: "Incident not found." });

  const content = text(req.body.content, 2000);
  if (content.length < 1) return res.status(400).json({ error: "Note content is required." });

  const result = db.prepare("INSERT INTO incident_notes(incident_id, user_id, content) VALUES(?,?,?)")
    .run(incident.id, req.user.id, content);

  const note = db.prepare("SELECT n.*, u.name AS author_name FROM incident_notes n JOIN users u ON u.id=n.user_id WHERE n.id=?")
    .get(result.lastInsertRowid);

  db.prepare("UPDATE incidents SET updated_at=CURRENT_TIMESTAMP WHERE id=?").run(incident.id);
  res.status(201).json({ note });
});

// Delete incident
router.delete("/:id", (req, res) => {
  const r = db.prepare("DELETE FROM incidents WHERE id=? AND user_id=?").run(Number(req.params.id), req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Incident not found." });
  res.status(204).end();
});

module.exports = router;
