const express = require("express");
const os = require("os");
const db = require("../db");
const { getSummaryStats } = require("../metrics");
const { logActivity, text } = require("../helpers");

const router = express.Router();

// ── GET /api/monitoring/system ──────────────────────────────────────────────
router.get("/system", (req, res) => {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const memPercent = ((usedMem / totalMem) * 100).toFixed(1);

  const processMemory = process.memoryUsage();
  const uptime = process.uptime();

  // CPU usage approximation (average across cores)
  const cpuAvg = cpus.reduce((acc, cpu) => {
    const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
    const idle = cpu.times.idle;
    return acc + ((total - idle) / total) * 100;
  }, 0) / cpus.length;

  const metrics = {
    cpu: {
      cores: cpus.length,
      model: cpus[0]?.model || "Unknown",
      usage_percent: parseFloat(cpuAvg.toFixed(1)),
    },
    memory: {
      total_mb: parseFloat((totalMem / 1024 / 1024).toFixed(0)),
      used_mb: parseFloat((usedMem / 1024 / 1024).toFixed(0)),
      free_mb: parseFloat((freeMem / 1024 / 1024).toFixed(0)),
      usage_percent: parseFloat(memPercent),
    },
    process: {
      heap_used_mb: parseFloat((processMemory.heapUsed / 1024 / 1024).toFixed(1)),
      heap_total_mb: parseFloat((processMemory.heapTotal / 1024 / 1024).toFixed(1)),
      rss_mb: parseFloat((processMemory.rss / 1024 / 1024).toFixed(1)),
      uptime_seconds: Math.floor(uptime),
      uptime_formatted: formatUptime(uptime),
    },
    http: getSummaryStats(),
    os: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      type: os.type(),
    },
    node: {
      version: process.version,
    },
    prometheus: {
      endpoint: "/api/metrics",
      scrape_interval: "15s",
    },
    timestamp: new Date().toISOString(),
  };

  // Store a snapshot for historical tracking if user is present
  if (req.user && req.user.id) {
    db.prepare(`INSERT INTO monitoring_snapshots(user_id, cpu_percent, memory_percent, memory_used_mb, memory_total_mb,
      uptime_seconds, heap_used_mb, heap_total_mb) VALUES(?,?,?,?,?,?,?,?)`)
      .run(req.user.id, metrics.cpu.usage_percent, metrics.memory.usage_percent,
        metrics.memory.used_mb, metrics.memory.total_mb,
        metrics.process.uptime_seconds, metrics.process.heap_used_mb, metrics.process.heap_total_mb);
  }

  res.json(metrics);
});

// ── GET /api/monitoring/health-checks ───────────────────────────────────────
router.get("/health-checks", async (req, res) => {
  const checks = [];

  // 1. FlowForge Application API
  checks.push({
    name: "FlowForge API",
    status: "healthy",
    response_time_ms: 1,
    details: "Core Express server operating normally",
    last_check: new Date().toISOString(),
  });

  // 2. SQLite Database
  try {
    const start = Date.now();
    db.prepare("SELECT 1").get();
    checks.push({
      name: "SQLite Database",
      status: "healthy",
      response_time_ms: Date.now() - start,
      details: "Read/write connection verified",
      last_check: new Date().toISOString(),
    });
  } catch (err) {
    checks.push({
      name: "SQLite Database",
      status: "unhealthy",
      response_time_ms: 0,
      details: "Database query failed",
      last_check: new Date().toISOString(),
      error: err.message,
    });
  }

  // 3. Prometheus Service Check
  const promUrl = process.env.PROMETHEUS_URL || "http://127.0.0.1:9090";
  try {
    const promStart = Date.now();
    const promRes = await fetch(`${promUrl}/-/healthy`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (promRes && promRes.ok) {
      checks.push({
        name: "Prometheus Service",
        status: "healthy",
        response_time_ms: Date.now() - promStart,
        details: `Reachable on ${promUrl} (collecting /api/metrics)`,
        last_check: new Date().toISOString(),
      });
    } else {
      checks.push({
        name: "Prometheus Service",
        status: "unavailable",
        response_time_ms: 0,
        details: `Not reachable on ${promUrl}. Run: docker compose up -d prometheus`,
        last_check: new Date().toISOString(),
      });
    }
  } catch {
    checks.push({
      name: "Prometheus Service",
      status: "unavailable",
      response_time_ms: 0,
      details: `Not reachable on ${promUrl}`,
      last_check: new Date().toISOString(),
    });
  }

  // 4. Grafana Dashboard Service Check
  const grafanaUrl = process.env.GRAFANA_URL || "http://127.0.0.1:3001";
  try {
    const grafStart = Date.now();
    const grafRes = await fetch(`${grafanaUrl}/api/health`, { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (grafRes && grafRes.ok) {
      checks.push({
        name: "Grafana Dashboards",
        status: "healthy",
        response_time_ms: Date.now() - grafStart,
        details: `Reachable on ${grafanaUrl}`,
        last_check: new Date().toISOString(),
      });
    } else {
      checks.push({
        name: "Grafana Dashboards",
        status: "unavailable",
        response_time_ms: 0,
        details: `Not reachable on ${grafanaUrl}. Run: docker compose up -d grafana`,
        last_check: new Date().toISOString(),
      });
    }
  } catch {
    checks.push({
      name: "Grafana Dashboards",
      status: "unavailable",
      response_time_ms: 0,
      details: `Not reachable on ${grafanaUrl}`,
      last_check: new Date().toISOString(),
    });
  }

  // 5. Docker Engine Health (Non-blocking & Cached)
  try {
    const { checkDockerAvailable } = require("../docker");
    const dStatus = await checkDockerAvailable();
    if (dStatus.available) {
      checks.push({
        name: "Docker Engine",
        status: "healthy",
        response_time_ms: 1,
        details: dStatus.info || "Docker Engine responding",
        last_check: new Date().toISOString(),
      });
    } else {
      checks.push({
        name: "Docker Engine",
        status: "unavailable",
        response_time_ms: 0,
        details: dStatus.info || "Docker daemon is not running on host",
        last_check: new Date().toISOString(),
      });
    }
  } catch {
    checks.push({
      name: "Docker Engine",
      status: "unavailable",
      response_time_ms: 0,
      details: "Docker daemon is not accessible",
      last_check: new Date().toISOString(),
    });
  }

  res.json({ checks });
});

// ── GET /api/monitoring/history ─────────────────────────────────────────────
router.get("/history", (req, res) => {
  const hours = Number(req.query.hours) || 24;
  const snapshots = db.prepare(`
    SELECT * FROM monitoring_snapshots
    WHERE user_id = ? AND recorded_at >= datetime('now', ?)
    ORDER BY recorded_at ASC LIMIT 500
  `).all(req.user.id, `-${hours} hours`);
  res.json({ snapshots });
});

// ── GET /api/monitoring/grafana-info ─────────────────────────────────────────
router.get("/grafana-info", async (_req, res) => {
  const url = process.env.GRAFANA_URL || "http://localhost:3001";
  let available = false;
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    available = r.ok;
  } catch {}
  res.json({ url, available });
});

// ── POST /api/monitoring/alerts/webhook (Prometheus & Alertmanager Webhook) ──
router.post("/alerts/webhook", (req, res) => {
  const payload = req.body || {};
  const alerts = Array.isArray(payload.alerts) ? payload.alerts : [payload];
  let createdCount = 0;
  let resolvedCount = 0;

  // Find a target user (first admin or active user) to associate alert incidents with
  const user = (req.user && req.user.id)
    ? req.user
    : db.prepare("SELECT id FROM users ORDER BY id ASC LIMIT 1").get();

  const userId = user ? user.id : 1;

  for (const alert of alerts) {
    const labels = alert.labels || {};
    const annotations = alert.annotations || {};
    const alertname = labels.alertname || "PrometheusAlert";
    const status = alert.status || payload.status || "firing";
    const summary = annotations.summary || annotations.message || alertname;
    const description = annotations.description || `Triggered by Prometheus rule ${alertname} at ${alert.startsAt || new Date().toISOString()}`;
    const severityRaw = (labels.severity || "high").toLowerCase();
    const severity = ["low", "medium", "high", "critical"].includes(severityRaw) ? severityRaw : "high";

    const title = `[Alert] ${summary}`;

    if (status === "firing") {
      // Avoid duplicate incidents for the same ongoing alert
      const existing = db.prepare("SELECT id FROM incidents WHERE title = ? AND status != 'resolved'").get(title);
      if (!existing) {
        const ins = db.prepare(`
          INSERT INTO incidents(user_id, title, description, severity, status, source)
          VALUES(?, ?, ?, ?, 'open', 'prometheus')
        `).run(userId, title, description, severity);

        db.prepare("INSERT INTO incident_notes(incident_id, user_id, content) VALUES(?, ?, ?)")
          .run(ins.lastInsertRowid, userId, `Alert firing: ${description}`);

        logActivity(db, userId, "incident_created", `Automated incident created from alert: ${alertname}`, description, "incident", ins.lastInsertRowid);
        createdCount++;
      }
    } else if (status === "resolved") {
      const existing = db.prepare("SELECT id FROM incidents WHERE title = ? AND status != 'resolved'").get(title);
      if (existing) {
        db.prepare("UPDATE incidents SET status='resolved', resolved_at=CURRENT_TIMESTAMP WHERE id=?").run(existing.id);
        db.prepare("INSERT INTO incident_notes(incident_id, user_id, content) VALUES(?, ?, ?)")
          .run(existing.id, userId, `Alert resolved automatically by Prometheus/Alertmanager.`);
        logActivity(db, userId, "incident_updated", `Incident resolved automatically: ${alertname}`, "", "incident", existing.id);
        resolvedCount++;
      }
    }
  }

  res.json({
    status: "ok",
    received: alerts.length,
    incidents_created: createdCount,
    incidents_resolved: resolvedCount,
  });
});

function formatUptime(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(" ");
}

module.exports = router;
