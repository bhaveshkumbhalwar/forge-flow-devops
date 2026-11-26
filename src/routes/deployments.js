const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// List environments
router.get("/environments", (req, res) => {
  const envs = db.prepare("SELECT * FROM environments WHERE user_id=? ORDER BY id").all(req.user.id);
  res.json({ environments: envs });
});

// List deployments
router.get("/", (req, res) => {
  const status = text(req.query.status, 20);
  const envId = req.query.environment_id ? Number(req.query.environment_id) : null;

  let sql = `SELECT d.*, e.name AS environment_name, e.slug AS environment_slug,
             p.name AS project_name, r.full_name AS repo_name
             FROM deployments d
             LEFT JOIN environments e ON e.id = d.environment_id
             LEFT JOIN projects p ON p.id = d.project_id
             LEFT JOIN repositories r ON r.id = d.repo_id
             WHERE d.user_id = ?`;
  const args = [req.user.id];

  if (status) { sql += " AND d.status = ?"; args.push(status); }
  if (envId) { sql += " AND d.environment_id = ?"; args.push(envId); }

  sql += " ORDER BY d.started_at DESC LIMIT 100";
  res.json({ deployments: db.prepare(sql).all(...args) });
});

// Create deployment
router.post("/", (req, res) => {
  const envId = Number(req.body.environment_id);
  const projectId = req.body.project_id ? Number(req.body.project_id) : null;
  const repoId = req.body.repo_id ? Number(req.body.repo_id) : null;
  const version = text(req.body.version, 50) || "1.0.0";
  const commitSha = text(req.body.commit_sha, 40);

  const env = db.prepare("SELECT * FROM environments WHERE id=? AND user_id=?").get(envId, req.user.id);
  if (!env) return res.status(400).json({ error: "Environment not found." });

  // Production confirmation
  if (env.slug === "production" && !req.body.confirm_production) {
    return res.status(400).json({ error: "Production deployment requires explicit confirmation.", require_confirmation: true });
  }

  const result = db.prepare(`INSERT INTO deployments(user_id, project_id, repo_id, environment_id, version, commit_sha, status, triggered_by)
    VALUES(?,?,?,?,?,?,'running','manual')`).run(req.user.id, projectId, repoId, envId, version, commitSha);
  const deploymentId = result.lastInsertRowid;

  logActivity(db, req.user.id, "deployment_started", `Started deployment v${version} to ${env.name}`, "", "deployment", Number(deploymentId));

  // Simulate deployment
  simulateDeployment(Number(deploymentId), req.user.id, env);

  const deployment = db.prepare("SELECT * FROM deployments WHERE id=?").get(deploymentId);
  res.status(201).json({ deployment });
});

async function simulateDeployment(deploymentId, userId, env) {
  const duration = 1000 + Math.floor(Math.random() * 2000);
  await new Promise(r => setTimeout(r, duration));
  if (!db.open) return;

  const success = Math.random() < 0.85;
  const status = success ? "success" : "failed";
  const logs = success
    ? `Deployment to ${env.name} completed successfully in ${duration}ms`
    : `Deployment to ${env.name} failed: simulated failure`;

  db.prepare("UPDATE deployments SET status=?, finished_at=CURRENT_TIMESTAMP, duration_ms=?, logs=? WHERE id=?")
    .run(status, duration, logs, deploymentId);

  if (!success) {
    db.prepare(`INSERT INTO incidents(user_id, title, description, severity, status, source, deployment_id)
      VALUES(?, ?, ?, ?, 'open', 'deployment', ?)`)
      .run(userId, `Deployment to ${env.name} failed`, `Automatic incident from failed deployment #${deploymentId}`,
        env.slug === "production" ? "critical" : "high", deploymentId);
    logActivity(db, userId, "deployment_failed", `Deployment #${deploymentId} to ${env.name} failed`, "", "deployment", deploymentId);
  } else {
    logActivity(db, userId, "deployment_success", `Deployment #${deploymentId} to ${env.name} succeeded`, "", "deployment", deploymentId);
  }
}

// Retry failed deployment
router.post("/:id/retry", (req, res) => {
  const dep = db.prepare("SELECT d.*, e.name AS env_name, e.slug AS env_slug FROM deployments d LEFT JOIN environments e ON e.id=d.environment_id WHERE d.id=? AND d.user_id=?")
    .get(Number(req.params.id), req.user.id);
  if (!dep) return res.status(404).json({ error: "Deployment not found." });
  if (dep.status !== "failed") return res.status(400).json({ error: "Only failed deployments can be retried." });

  const result = db.prepare(`INSERT INTO deployments(user_id, project_id, repo_id, environment_id, version, commit_sha, status, triggered_by)
    VALUES(?,?,?,?,?,?,'running','retry')`)
    .run(req.user.id, dep.project_id, dep.repo_id, dep.environment_id, dep.version, dep.commit_sha);
  const deploymentId = Number(result.lastInsertRowid);

  logActivity(db, req.user.id, "deployment_started", `Retried deployment v${dep.version} to ${dep.env_name || "environment"}`, "", "deployment", deploymentId);
  simulateDeployment(deploymentId, req.user.id, { name: dep.env_name || "environment", slug: dep.env_slug || "" });

  const deployment = db.prepare("SELECT * FROM deployments WHERE id=?").get(deploymentId);
  res.status(201).json({ deployment });
});

// Rollback deployment
router.post("/:id/rollback", (req, res) => {
  const dep = db.prepare("SELECT d.*, e.name AS env_name FROM deployments d LEFT JOIN environments e ON e.id=d.environment_id WHERE d.id=? AND d.user_id=?")
    .get(Number(req.params.id), req.user.id);
  if (!dep) return res.status(404).json({ error: "Deployment not found." });

  // Create a rollback deployment
  const result = db.prepare(`INSERT INTO deployments(user_id, project_id, repo_id, environment_id, version, commit_sha, status, triggered_by, logs)
    VALUES(?,?,?,?,?,?,'success','rollback',?)`)
    .run(req.user.id, dep.project_id, dep.repo_id, dep.environment_id,
      dep.version + "-rollback", dep.commit_sha, `Rolled back to deployment #${dep.id}`);

  db.prepare("UPDATE deployments SET status='rolled_back' WHERE id=?").run(dep.id);
  logActivity(db, req.user.id, "deployment_rollback", `Rolled back deployment #${dep.id}`, "", "deployment", dep.id);

  const rollback = db.prepare("SELECT * FROM deployments WHERE id=?").get(result.lastInsertRowid);
  res.status(201).json({ deployment: rollback });
});

// Get deployment detail
router.get("/:id", (req, res) => {
  const dep = db.prepare(`SELECT d.*, e.name AS environment_name, e.slug AS environment_slug,
    p.name AS project_name, r.full_name AS repo_name
    FROM deployments d
    LEFT JOIN environments e ON e.id = d.environment_id
    LEFT JOIN projects p ON p.id = d.project_id
    LEFT JOIN repositories r ON r.id = d.repo_id
    WHERE d.id=? AND d.user_id=?`).get(Number(req.params.id), req.user.id);
  if (!dep) return res.status(404).json({ error: "Deployment not found." });
  res.json({ deployment: dep });
});

module.exports = router;
