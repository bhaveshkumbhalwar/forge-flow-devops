const express = require("express");
const os = require("os");
const db = require("../db");

const router = express.Router();

// System monitoring snapshot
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
    timestamp: new Date().toISOString(),
  };

  // Store a snapshot for historical tracking
  db.prepare(`INSERT INTO monitoring_snapshots(user_id, cpu_percent, memory_percent, memory_used_mb, memory_total_mb,
    uptime_seconds, heap_used_mb, heap_total_mb) VALUES(?,?,?,?,?,?,?,?)`)
    .run(req.user.id, metrics.cpu.usage_percent, metrics.memory.usage_percent,
      metrics.memory.used_mb, metrics.memory.total_mb,
      metrics.process.uptime_seconds, metrics.process.heap_used_mb, metrics.process.heap_total_mb);

  res.json(metrics);
});

// Health checks
router.get("/health-checks", (req, res) => {
  const checks = [];

  // Application health
  checks.push({
    name: "FlowForge API",
    status: "healthy",
    response_time_ms: 1,
    last_check: new Date().toISOString(),
  });

  // Database health
  try {
    const start = Date.now();
    db.prepare("SELECT 1").get();
    checks.push({
      name: "SQLite Database",
      status: "healthy",
      response_time_ms: Date.now() - start,
      last_check: new Date().toISOString(),
    });
  } catch {
    checks.push({
      name: "SQLite Database",
      status: "unhealthy",
      response_time_ms: 0,
      last_check: new Date().toISOString(),
      error: "Database connection failed",
    });
  }

  // Docker health
  try {
    const { execSync } = require("child_process");
    const start = Date.now();
    execSync("docker info", { timeout: 5000, stdio: "pipe" });
    checks.push({
      name: "Docker Engine",
      status: "healthy",
      response_time_ms: Date.now() - start,
      last_check: new Date().toISOString(),
    });
  } catch {
    checks.push({
      name: "Docker Engine",
      status: "unavailable",
      response_time_ms: 0,
      last_check: new Date().toISOString(),
      error: "Docker is not running",
    });
  }

  res.json({ checks });
});

// Historical metrics
router.get("/history", (req, res) => {
  const hours = Number(req.query.hours) || 24;
  const snapshots = db.prepare(`
    SELECT * FROM monitoring_snapshots
    WHERE user_id = ? AND recorded_at >= datetime('now', ?)
    ORDER BY recorded_at ASC LIMIT 500
  `).all(req.user.id, `-${hours} hours`);
  res.json({ snapshots });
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
