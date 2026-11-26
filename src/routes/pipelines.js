const express = require("express");
const db = require("../db");
const { text, logActivity } = require("../helpers");
const { getToken, ghFetch } = require("./github");

const router = express.Router();

const STAGE_NAMES = ["Source", "Build", "Test", "Docker", "Deploy"];

// List pipelines
router.get("/", (req, res) => {
  const pipelines = db.prepare(`
    SELECT p.*, r.full_name AS repo_name,
      (SELECT status FROM pipeline_runs WHERE pipeline_id = p.id ORDER BY started_at DESC LIMIT 1) AS last_status,
      (SELECT started_at FROM pipeline_runs WHERE pipeline_id = p.id ORDER BY started_at DESC LIMIT 1) AS last_run_at,
      (SELECT duration_ms FROM pipeline_runs WHERE pipeline_id = p.id ORDER BY started_at DESC LIMIT 1) AS last_duration
    FROM pipelines p
    LEFT JOIN repositories r ON r.id = p.repo_id
    WHERE p.user_id = ? ORDER BY p.updated_at DESC
  `).all(req.user.id);
  res.json({ pipelines });
});

// Create pipeline
router.post("/", (req, res) => {
  const name = text(req.body.name, 100);
  const repoId = req.body.repo_id ? Number(req.body.repo_id) : null;
  const branch = text(req.body.branch, 100) || "main";

  if (name.length < 2) return res.status(400).json({ error: "Pipeline name must contain at least 2 characters." });
  if (repoId) {
    const repo = db.prepare("SELECT id FROM repositories WHERE id=? AND user_id=?").get(repoId, req.user.id);
    if (!repo) return res.status(400).json({ error: "Repository not found." });
  }

  const result = db.prepare("INSERT INTO pipelines(user_id, name, repo_id, branch) VALUES(?,?,?,?)")
    .run(req.user.id, name, repoId, branch);
  const pipeline = db.prepare("SELECT * FROM pipelines WHERE id=?").get(result.lastInsertRowid);
  logActivity(db, req.user.id, "pipeline_created", `Created pipeline "${name}"`, "", "pipeline", pipeline.id);
  res.status(201).json({ pipeline });
});

// Get run detail by runId (direct alias)
router.get("/runs/:runId", (req, res) => {
  const runId = Number(req.params.runId);
  const run = db.prepare(`
    SELECT pr.*, p.name AS pipeline_name, p.user_id
    FROM pipeline_runs pr JOIN pipelines p ON p.id = pr.pipeline_id
    WHERE pr.id = ? AND p.user_id = ?
  `).get(runId, req.user.id);
  if (!run) return res.status(404).json({ error: "Run not found." });

  const stages = db.prepare("SELECT * FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(run.id);
  res.json({ run, stages });
});

// Get run logs
router.get("/runs/:runId/logs", (req, res) => {
  const runId = Number(req.params.runId);
  const run = db.prepare(`
    SELECT pr.*, p.name AS pipeline_name, p.user_id
    FROM pipeline_runs pr JOIN pipelines p ON p.id = pr.pipeline_id
    WHERE pr.id = ? AND p.user_id = ?
  `).get(runId, req.user.id);
  if (!run) return res.status(404).json({ error: "Run not found." });

  const stages = db.prepare("SELECT id, name, status, duration_ms, logs FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(run.id);
  const fullLog = stages.map(s => `=== Stage: ${s.name} [${s.status}] (${s.duration_ms ? Math.round(s.duration_ms / 1000) : 0}s) ===\n${s.logs || "No logs recorded."}`).join("\n\n");
  res.json({ run_id: runId, stages, logs: fullLog });
});

// Get pipeline detail
router.get("/:id", (req, res) => {
  const pipeline = db.prepare(`
    SELECT p.*, r.full_name AS repo_name
    FROM pipelines p LEFT JOIN repositories r ON r.id = p.repo_id
    WHERE p.id = ? AND p.user_id = ?
  `).get(Number(req.params.id), req.user.id);
  if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

  const runs = db.prepare("SELECT * FROM pipeline_runs WHERE pipeline_id = ? ORDER BY started_at DESC LIMIT 50").all(pipeline.id);
  res.json({ pipeline, runs });
});

// Get pipeline runs
router.get("/:id/runs", (req, res) => {
  const pipeline = db.prepare("SELECT * FROM pipelines WHERE id = ? AND user_id = ?").get(Number(req.params.id), req.user.id);
  if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

  const runs = db.prepare("SELECT * FROM pipeline_runs WHERE pipeline_id = ? ORDER BY started_at DESC LIMIT 50").all(pipeline.id);
  res.json({ runs });
});

// Update pipeline (PATCH or PUT)
const updatePipeline = (req, res) => {
  const id = Number(req.params.id);
  const p = db.prepare("SELECT * FROM pipelines WHERE id = ? AND user_id = ?").get(id, req.user.id);
  if (!p) return res.status(404).json({ error: "Pipeline not found." });

  const name = req.body.name === undefined ? p.name : text(req.body.name, 100);
  const branch = req.body.branch === undefined ? p.branch : (text(req.body.branch, 80) || "main");
  const repo_id = req.body.repo_id === undefined ? p.repo_id : (req.body.repo_id ? Number(req.body.repo_id) : null);
  const config = req.body.config === undefined ? p.config : (typeof req.body.config === "string" ? req.body.config : JSON.stringify(req.body.config));

  if (name.length < 2) return res.status(400).json({ error: "Pipeline name must contain at least 2 characters." });

  db.prepare("UPDATE pipelines SET name=?, branch=?, repo_id=?, config=?, updated_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=?")
    .run(name, branch, repo_id, config, id, req.user.id);

  logActivity(db, req.user.id, "pipeline_updated", `Updated pipeline "${name}"`, "", "pipeline", id);
  res.json({ pipeline: db.prepare("SELECT * FROM pipelines WHERE id=? AND user_id=?").get(id, req.user.id) });
};

router.patch("/:id", updatePipeline);
router.put("/:id", updatePipeline);

// Run pipeline
router.post("/:id/run", async (req, res, next) => {
  try {
    const pipeline = db.prepare(`
      SELECT p.*, r.full_name AS repo_name
      FROM pipelines p LEFT JOIN repositories r ON r.id = p.repo_id
      WHERE p.id = ? AND p.user_id = ?
    `).get(Number(req.params.id), req.user.id);
    if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

    // Create run
    const runResult = db.prepare(
      "INSERT INTO pipeline_runs(pipeline_id, status, trigger_type) VALUES(?, 'running', 'manual')"
    ).run(pipeline.id);
    const runId = runResult.lastInsertRowid;

    // Create stages
    for (let i = 0; i < STAGE_NAMES.length; i++) {
      db.prepare("INSERT INTO pipeline_stages(run_id, name, stage_order, status) VALUES(?,?,?,?)")
        .run(runId, STAGE_NAMES[i], i, "pending");
    }

    logActivity(db, req.user.id, "pipeline_started", `Started pipeline "${pipeline.name}"`, "", "pipeline_run", Number(runId));

    // Simulate pipeline execution asynchronously
    simulatePipeline(runId, pipeline, req.user.id);

    const run = db.prepare("SELECT * FROM pipeline_runs WHERE id=?").get(runId);
    const stages = db.prepare("SELECT * FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(Number(runId));
    res.status(201).json({ run, stages });
  } catch (e) {
    next(e);
  }
});

async function simulatePipeline(runId, pipeline, userId) {
  if (!db.open) return;
  const stages = db.prepare("SELECT * FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(Number(runId));
  let failed = false;

  for (const stage of stages) {
    if (!db.open) return;
    if (failed) {
      db.prepare("UPDATE pipeline_stages SET status='skipped' WHERE id=?").run(stage.id);
      continue;
    }

    db.prepare("UPDATE pipeline_stages SET status='running', started_at=CURRENT_TIMESTAMP WHERE id=?").run(stage.id);

    // Try to actually trigger GitHub Actions if repo connected
    if (stage.name === "Source" && pipeline.repo_id) {
      const token = getToken(userId);
      if (token) {
        try {
          const commits = await ghFetch(token, `/repos/${pipeline.repo_name}/commits?sha=${pipeline.branch}&per_page=1`);
          if (commits.length > 0 && db.open) {
            db.prepare("UPDATE pipeline_runs SET commit_sha=?, commit_msg=? WHERE id=?")
              .run(commits[0].sha?.slice(0, 7) || "", commits[0].commit?.message?.slice(0, 200) || "", Number(runId));
          }
        } catch {}
      }
    }

    // Simulate execution time (100-800ms per stage)
    const duration = 100 + Math.floor(Math.random() * 700);
    await new Promise(r => setTimeout(r, duration));
    if (!db.open) return;

    // 90% chance of success per stage (unless no repo for Build/Test)
    const success = Math.random() < 0.9;
    if (success) {
      db.prepare("UPDATE pipeline_stages SET status='success', finished_at=CURRENT_TIMESTAMP, duration_ms=?, logs=? WHERE id=?")
        .run(duration, `[${stage.name}] Completed successfully in ${duration}ms`, stage.id);
    } else {
      failed = true;
      db.prepare("UPDATE pipeline_stages SET status='failed', finished_at=CURRENT_TIMESTAMP, duration_ms=?, logs=? WHERE id=?")
        .run(duration, `[${stage.name}] Failed: simulated failure`, stage.id);
    }
  }

  if (!db.open) return;
  const totalDuration = stages.length * 400;
  const finalStatus = failed ? "failed" : "success";
  db.prepare("UPDATE pipeline_runs SET status=?, finished_at=CURRENT_TIMESTAMP, duration_ms=? WHERE id=?")
    .run(finalStatus, totalDuration, Number(runId));

  if (failed) {
    // Auto-create incident for failed pipeline
    db.prepare(`INSERT INTO incidents(user_id, title, description, severity, status, source, pipeline_run_id)
      VALUES(?, ?, ?, 'high', 'open', 'pipeline', ?)`)
      .run(userId, `Pipeline "${pipeline.name}" failed`, `Automatic incident created from failed pipeline run #${runId}`, Number(runId));
    logActivity(db, userId, "pipeline_failed", `Pipeline "${pipeline.name}" failed`, "", "pipeline_run", Number(runId));
  } else {
    logActivity(db, userId, "pipeline_success", `Pipeline "${pipeline.name}" succeeded`, "", "pipeline_run", Number(runId));
  }
}

// Get run detail
router.get("/:id/runs/:runId", (req, res) => {
  const pipeline = db.prepare("SELECT * FROM pipelines WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

  const run = db.prepare("SELECT * FROM pipeline_runs WHERE id=? AND pipeline_id=?").get(Number(req.params.runId), pipeline.id);
  if (!run) return res.status(404).json({ error: "Run not found." });

  const stages = db.prepare("SELECT * FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(run.id);
  res.json({ run, stages });
});

// Retry a failed run
router.post("/:id/runs/:runId/retry", async (req, res, next) => {
  try {
    const pipeline = db.prepare(`
      SELECT p.*, r.full_name AS repo_name
      FROM pipelines p LEFT JOIN repositories r ON r.id = p.repo_id
      WHERE p.id=? AND p.user_id=?
    `).get(Number(req.params.id), req.user.id);
    if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

    const oldRun = db.prepare("SELECT * FROM pipeline_runs WHERE id=? AND pipeline_id=?").get(Number(req.params.runId), pipeline.id);
    if (!oldRun) return res.status(404).json({ error: "Run not found." });
    if (oldRun.status !== "failed") return res.status(400).json({ error: "Only failed runs can be retried." });

    // Create new run
    const runResult = db.prepare("INSERT INTO pipeline_runs(pipeline_id, status, trigger_type) VALUES(?, 'running', 'retry')").run(pipeline.id);
    const runId = runResult.lastInsertRowid;

    for (let i = 0; i < STAGE_NAMES.length; i++) {
      db.prepare("INSERT INTO pipeline_stages(run_id, name, stage_order, status) VALUES(?,?,?,?)").run(runId, STAGE_NAMES[i], i, "pending");
    }

    simulatePipeline(runId, pipeline, req.user.id);

    const run = db.prepare("SELECT * FROM pipeline_runs WHERE id=?").get(runId);
    const stages = db.prepare("SELECT * FROM pipeline_stages WHERE run_id=? ORDER BY stage_order").all(Number(runId));
    res.status(201).json({ run, stages });
  } catch (e) { next(e); }
});

// Cancel a running pipeline
router.post("/:id/runs/:runId/cancel", (req, res) => {
  const pipeline = db.prepare("SELECT * FROM pipelines WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  if (!pipeline) return res.status(404).json({ error: "Pipeline not found." });

  const run = db.prepare("SELECT * FROM pipeline_runs WHERE id=? AND pipeline_id=?").get(Number(req.params.runId), pipeline.id);
  if (!run) return res.status(404).json({ error: "Run not found." });
  if (run.status !== "running" && run.status !== "pending") return res.status(400).json({ error: "Only running/pending runs can be cancelled." });

  db.prepare("UPDATE pipeline_runs SET status='cancelled', finished_at=CURRENT_TIMESTAMP WHERE id=?").run(run.id);
  db.prepare("UPDATE pipeline_stages SET status='skipped' WHERE run_id=? AND status IN ('pending','running')").run(run.id);
  logActivity(db, req.user.id, "pipeline_cancelled", `Cancelled pipeline "${pipeline.name}"`, "", "pipeline_run", run.id);
  res.json({ run: db.prepare("SELECT * FROM pipeline_runs WHERE id=?").get(run.id) });
});

// Delete pipeline
router.delete("/:id", (req, res) => {
  const p = db.prepare("SELECT name FROM pipelines WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  const r = db.prepare("DELETE FROM pipelines WHERE id=? AND user_id=?").run(Number(req.params.id), req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Pipeline not found." });
  if (p) logActivity(db, req.user.id, "pipeline_deleted", `Deleted pipeline "${p.name}"`, "", "pipeline", Number(req.params.id));
  res.status(204).end();
});

module.exports = router;
