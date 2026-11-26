const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// List tasks
router.get("/", (req, res) => {
  const status = text(req.query.status, 20);
  const priority = text(req.query.priority, 20);
  const search = text(req.query.search, 100);
  const statuses = ["todo", "in_progress", "done"];
  const priorities = ["low", "medium", "high"];

  let sql = "SELECT t.*, p.name AS project_name FROM tasks t JOIN projects p ON p.id = t.project_id WHERE p.user_id = ?";
  const args = [req.user.id];

  if (status) {
    if (!statuses.includes(status)) return res.status(400).json({ error: "Invalid status filter." });
    sql += " AND t.status = ?"; args.push(status);
  }
  if (priority) {
    if (!priorities.includes(priority)) return res.status(400).json({ error: "Invalid priority filter." });
    sql += " AND t.priority = ?"; args.push(priority);
  }
  if (search) {
    sql += " AND (t.title LIKE ? OR t.description LIKE ?)";
    args.push(`%${search}%`, `%${search}%`);
  }
  sql += " ORDER BY CASE t.status WHEN 'todo' THEN 1 WHEN 'in_progress' THEN 2 ELSE 3 END, t.created_at DESC";
  res.json({ tasks: db.prepare(sql).all(...args) });
});

// Create task
router.post("/", (req, res) => {
  const projectId = Number(req.body.projectId);
  const title = text(req.body.title, 120);
  const description = text(req.body.description, 2000);
  const priority = req.body.priority || "medium";
  const dueDate = req.body.dueDate || null;

  if (title.length < 2) return res.status(400).json({ error: "Task title must contain at least 2 characters." });
  if (!["low", "medium", "high"].includes(priority)) return res.status(400).json({ error: "Priority must be low, medium, or high." });
  if (dueDate !== null && (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate))))
    return res.status(400).json({ error: "Due date must use YYYY-MM-DD." });
  if (!db.prepare("SELECT id FROM projects WHERE id = ? AND user_id = ?").get(projectId, req.user.id))
    return res.status(400).json({ error: "Choose one of your own projects." });

  const r = db.prepare("INSERT INTO tasks(project_id, title, description, priority, due_date) VALUES(?,?,?,?,?)")
    .run(projectId, title, description, priority, dueDate);
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(r.lastInsertRowid);
  logActivity(db, req.user.id, "task_created", `Created task "${title}"`, "", "task", task.id);
  res.status(201).json({ task });
});

// Get task by ID
router.get("/:id", (req, res) => {
  const id = Number(req.params.id);
  const task = db.prepare(`
    SELECT t.*, p.name AS project_name
    FROM tasks t JOIN projects p ON p.id = t.project_id
    WHERE t.id = ? AND p.user_id = ?
  `).get(id, req.user.id);
  if (!task) return res.status(404).json({ error: "Task not found." });
  res.json({ task });
});

// Update task (PATCH or PUT)
const updateTask = (req, res) => {
  const id = Number(req.params.id);
  const t = db.prepare("SELECT t.* FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.user_id = ?").get(id, req.user.id);
  if (!t) return res.status(404).json({ error: "Task not found." });

  const title = req.body.title === undefined ? t.title : text(req.body.title, 120);
  const description = req.body.description === undefined ? t.description : text(req.body.description, 2000);
  const status = req.body.status === undefined ? t.status : req.body.status;
  const priority = req.body.priority === undefined ? t.priority : req.body.priority;
  const dueDate = req.body.dueDate === undefined ? t.due_date : (req.body.dueDate || null);

  if (title.length < 2) return res.status(400).json({ error: "Task title must contain at least 2 characters." });
  if (!["todo", "in_progress", "done"].includes(status)) return res.status(400).json({ error: "Invalid task status." });
  if (!["low", "medium", "high"].includes(priority)) return res.status(400).json({ error: "Invalid priority." });
  if (dueDate !== null && (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(Date.parse(dueDate))))
    return res.status(400).json({ error: "Due date must use YYYY-MM-DD." });

  db.prepare("UPDATE tasks SET title=?, description=?, status=?, priority=?, due_date=?, updated_at=CURRENT_TIMESTAMP WHERE id=?")
    .run(title, description, status, priority, dueDate, id);
  logActivity(db, req.user.id, "task_updated", `Updated task "${title}"`, `Status: ${status}`, "task", id);
  res.json({ task: db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) });
};

router.patch("/:id", updateTask);
router.put("/:id", updateTask);

// Delete task
router.delete("/:id", (req, res) => {
  const t = db.prepare("SELECT t.title FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.user_id = ?").get(Number(req.params.id), req.user.id);
  const r = db.prepare("DELETE FROM tasks WHERE id IN (SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id WHERE t.id = ? AND p.user_id = ?)").run(Number(req.params.id), req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Task not found." });
  if (t) logActivity(db, req.user.id, "task_deleted", `Deleted task "${t.title}"`, "", "task", Number(req.params.id));
  res.status(204).end();
});

module.exports = router;
