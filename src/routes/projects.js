const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// List projects
router.get("/", (req, res) => {
  const projects = db.prepare(`
    SELECT p.*, COUNT(t.id) task_count,
           SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) completed_count
    FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
    WHERE p.user_id = ? GROUP BY p.id ORDER BY p.updated_at DESC
  `).all(req.user.id);

  res.json({
    projects: projects.map(p => ({
      ...p,
      task_count: p.task_count || 0,
      completed_count: p.completed_count || 0,
      progress: p.task_count ? Math.round((p.completed_count || 0) / p.task_count * 100) : 0,
    })),
  });
});

// Create project
router.post("/", (req, res) => {
  const name = text(req.body.name, 100);
  const description = text(req.body.description, 1000);
  if (name.length < 2) return res.status(400).json({ error: "Project name must contain at least 2 characters." });

  const result = db.prepare("INSERT INTO projects(user_id, name, description) VALUES(?,?,?)").run(req.user.id, name, description);
  const project = db.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?").get(result.lastInsertRowid, req.user.id);
  logActivity(db, req.user.id, "project_created", `Created project "${name}"`, "", "project", project.id);
  res.status(201).json({ project });
});

// Get project by ID
router.get("/:id", (req, res) => {
  const p = db.prepare(`
    SELECT p.*, COUNT(t.id) task_count,
           SUM(CASE WHEN t.status='done' THEN 1 ELSE 0 END) completed_count
    FROM projects p LEFT JOIN tasks t ON t.project_id = p.id
    WHERE p.id = ? AND p.user_id = ? GROUP BY p.id
  `).get(Number(req.params.id), req.user.id);
  if (!p) return res.status(404).json({ error: "Project not found." });

  res.json({
    project: {
      ...p,
      task_count: p.task_count || 0,
      completed_count: p.completed_count || 0,
      progress: p.task_count ? Math.round((p.completed_count || 0) / p.task_count * 100) : 0,
    },
  });
});

// Update project (PATCH or PUT)
const updateProject = (req, res) => {
  const id = Number(req.params.id);
  const name = text(req.body.name, 100);
  const description = text(req.body.description, 1000);
  const p = db.prepare("SELECT * FROM projects WHERE id = ? AND user_id = ?").get(id, req.user.id);
  if (!p) return res.status(404).json({ error: "Project not found." });
  if (req.body.name !== undefined && name.length < 2) return res.status(400).json({ error: "Project name must contain at least 2 characters." });

  db.prepare("UPDATE projects SET name=?, description=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?")
    .run(req.body.name === undefined ? p.name : name, req.body.description === undefined ? p.description : description, id, req.user.id);
  logActivity(db, req.user.id, "project_updated", `Updated project "${req.body.name === undefined ? p.name : name}"`, "", "project", id);
  res.json({ project: db.prepare("SELECT * FROM projects WHERE id=? AND user_id=?").get(id, req.user.id) });
};

router.patch("/:id", updateProject);
router.put("/:id", updateProject);

// Delete project
router.delete("/:id", (req, res) => {
  const p = db.prepare("SELECT name FROM projects WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  const r = db.prepare("DELETE FROM projects WHERE id=? AND user_id=?").run(Number(req.params.id), req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Project not found." });
  if (p) logActivity(db, req.user.id, "project_deleted", `Deleted project "${p.name}"`, "", "project", Number(req.params.id));
  res.status(204).end();
});

module.exports = router;
