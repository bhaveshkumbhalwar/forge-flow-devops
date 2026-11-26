const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// Get all settings
router.get("/", (req, res) => {
  const settings = db.prepare("SELECT key, value, updated_at FROM integration_settings WHERE user_id=?").all(req.user.id);
  const settingsMap = {};
  for (const s of settings) {
    // Never return token values in full
    settingsMap[s.key] = s.key.includes("token") ? "••••••••" : s.value;
  }
  res.json({ settings: settingsMap });
});

// Update a setting
router.put("/:key", (req, res) => {
  const key = text(req.params.key, 100);
  const value = text(req.body.value, 2000);
  if (!key) return res.status(400).json({ error: "Setting key is required." });

  db.prepare(`INSERT INTO integration_settings(user_id, key, value) VALUES(?,?,?)
    ON CONFLICT(user_id, key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`)
    .run(req.user.id, key, value);

  logActivity(db, req.user.id, "settings_updated", `Updated setting: ${key}`, "", "settings", null);
  res.json({ key, updated: true });
});

// Delete a setting
router.delete("/:key", (req, res) => {
  const r = db.prepare("DELETE FROM integration_settings WHERE user_id=? AND key=?").run(req.user.id, text(req.params.key, 100));
  if (!r.changes) return res.status(404).json({ error: "Setting not found." });
  res.status(204).end();
});

// Profile update
router.patch("/profile", async (req, res) => {
  const name = text(req.body.name, 80);
  if (name && name.length < 2) return res.status(400).json({ error: "Name must contain at least 2 characters." });

  if (name) {
    db.prepare("UPDATE users SET name=? WHERE id=?").run(name, req.user.id);
  }

  const user = db.prepare("SELECT id, name, email FROM users WHERE id=?").get(req.user.id);
  res.json({ user });
});

// Activity log
router.get("/activity", (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const activities = db.prepare("SELECT * FROM activity_log WHERE user_id=? ORDER BY created_at DESC LIMIT ?").all(req.user.id, limit);
  res.json({ activities });
});

module.exports = router;
