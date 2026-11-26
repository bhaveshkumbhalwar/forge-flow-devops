const express = require("express");
const db = require("../db");

const router = express.Router();

// DevOps analytics
router.get("/", (req, res) => {
  const userId = req.user.id;
  const days = Number(req.query.days) || 30;
  const since = `-${days} days`;

  // Pipeline stats
  const pipelineTotal = db.prepare(`SELECT COUNT(*) n FROM pipeline_runs pr JOIN pipelines p ON p.id=pr.pipeline_id WHERE p.user_id=? AND pr.started_at >= datetime('now', ?)`).get(userId, since).n;
  const pipelineSuccess = db.prepare(`SELECT COUNT(*) n FROM pipeline_runs pr JOIN pipelines p ON p.id=pr.pipeline_id WHERE p.user_id=? AND pr.status='success' AND pr.started_at >= datetime('now', ?)`).get(userId, since).n;
  const pipelineFailed = db.prepare(`SELECT COUNT(*) n FROM pipeline_runs pr JOIN pipelines p ON p.id=pr.pipeline_id WHERE p.user_id=? AND pr.status='failed' AND pr.started_at >= datetime('now', ?)`).get(userId, since).n;
  const avgPipelineDuration = db.prepare(`SELECT AVG(pr.duration_ms) avg FROM pipeline_runs pr JOIN pipelines p ON p.id=pr.pipeline_id WHERE p.user_id=? AND pr.duration_ms IS NOT NULL AND pr.started_at >= datetime('now', ?)`).get(userId, since).avg || 0;

  // Deployment stats
  const deployTotal = db.prepare(`SELECT COUNT(*) n FROM deployments WHERE user_id=? AND started_at >= datetime('now', ?)`).get(userId, since).n;
  const deploySuccess = db.prepare(`SELECT COUNT(*) n FROM deployments WHERE user_id=? AND status='success' AND started_at >= datetime('now', ?)`).get(userId, since).n;
  const deployFailed = db.prepare(`SELECT COUNT(*) n FROM deployments WHERE user_id=? AND status='failed' AND started_at >= datetime('now', ?)`).get(userId, since).n;

  // Incident stats
  const incidentsTotal = db.prepare(`SELECT COUNT(*) n FROM incidents WHERE user_id=? AND created_at >= datetime('now', ?)`).get(userId, since).n;
  const incidentsResolved = db.prepare(`SELECT COUNT(*) n FROM incidents WHERE user_id=? AND status='resolved' AND created_at >= datetime('now', ?)`).get(userId, since).n;
  const incidentsOpen = db.prepare(`SELECT COUNT(*) n FROM incidents WHERE user_id=? AND status!='resolved'`).get(userId).n;

  // MTTR (mean time to recovery) in minutes
  const mttrResult = db.prepare(`
    SELECT AVG((julianday(resolved_at) - julianday(created_at)) * 24 * 60) avg_minutes
    FROM incidents WHERE user_id=? AND status='resolved' AND resolved_at IS NOT NULL AND created_at >= datetime('now', ?)
  `).get(userId, since);
  const mttr = mttrResult.avg_minutes ? parseFloat(mttrResult.avg_minutes.toFixed(1)) : null;

  // DORA metrics
  const deploymentFrequency = deployTotal > 0 ? parseFloat((deployTotal / days).toFixed(2)) : 0;
  const changeFailureRate = deployTotal > 0 ? parseFloat(((deployFailed / deployTotal) * 100).toFixed(1)) : 0;
  const pipelineReliability = pipelineTotal > 0 ? parseFloat(((pipelineSuccess / pipelineTotal) * 100).toFixed(1)) : 0;

  // Daily deployment data for chart
  const deploymentHistory = db.prepare(`
    SELECT date(started_at) AS day, COUNT(*) total,
      SUM(CASE WHEN status='success' THEN 1 ELSE 0 END) success_count,
      SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed_count
    FROM deployments WHERE user_id=? AND started_at >= datetime('now', ?)
    GROUP BY date(started_at) ORDER BY day
  `).all(userId, since);

  // Daily pipeline data for chart
  const pipelineHistory = db.prepare(`
    SELECT date(pr.started_at) AS day, COUNT(*) total,
      SUM(CASE WHEN pr.status='success' THEN 1 ELSE 0 END) success_count,
      SUM(CASE WHEN pr.status='failed' THEN 1 ELSE 0 END) failed_count
    FROM pipeline_runs pr JOIN pipelines p ON p.id=pr.pipeline_id
    WHERE p.user_id=? AND pr.started_at >= datetime('now', ?)
    GROUP BY date(pr.started_at) ORDER BY day
  `).all(userId, since);

  // Daily incident data for chart
  const incidentHistory = db.prepare(`
    SELECT date(created_at) AS day, COUNT(*) total,
      SUM(CASE WHEN severity='critical' THEN 1 ELSE 0 END) critical_count,
      SUM(CASE WHEN severity='high' THEN 1 ELSE 0 END) high_count
    FROM incidents WHERE user_id=? AND created_at >= datetime('now', ?)
    GROUP BY date(created_at) ORDER BY day
  `).all(userId, since);

  res.json({
    period_days: days,
    pipelines: {
      total: pipelineTotal,
      success: pipelineSuccess,
      failed: pipelineFailed,
      reliability: pipelineReliability,
      avg_duration_ms: Math.round(avgPipelineDuration),
    },
    deployments: {
      total: deployTotal,
      success: deploySuccess,
      failed: deployFailed,
      frequency_per_day: deploymentFrequency,
      change_failure_rate: changeFailureRate,
    },
    incidents: {
      total: incidentsTotal,
      resolved: incidentsResolved,
      open: incidentsOpen,
      mttr_minutes: mttr,
    },
    charts: {
      deployment_history: deploymentHistory,
      pipeline_history: pipelineHistory,
      incident_history: incidentHistory,
    },
    insufficient_data: pipelineTotal === 0 && deployTotal === 0 && incidentsTotal === 0,
  });
});

module.exports = router;
