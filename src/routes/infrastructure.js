const express = require("express");
const os = require("os");
const fs = require("fs");
const db = require("../db");
const { getDockerEngineInfo } = require("../docker");

const router = express.Router();

// Infrastructure overview
router.get("/", async (req, res) => {
  const infra = {
    server: {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      os_release: os.release(),
      os_type: os.type(),
      cpus: os.cpus().length,
      cpu_model: os.cpus()[0]?.model || "Unknown",
      total_memory_gb: parseFloat((os.totalmem() / 1024 / 1024 / 1024).toFixed(1)),
      free_memory_gb: parseFloat((os.freemem() / 1024 / 1024 / 1024).toFixed(1)),
      uptime_hours: parseFloat((os.uptime() / 3600).toFixed(1)),
    },
    docker: await getDockerEngineInfo(),
    node: { version: process.version, pid: process.pid },
    database: { type: "SQLite", status: "connected" },
    services: [],
    terraform: { available: false, version: null },
  };

  // Check disk usage safely using statfs if supported, or fallback
  try {
    if (fs.statfsSync) {
      const stat = fs.statfsSync("/");
      const total = stat.blocks * stat.bsize;
      const free = stat.bfree * stat.bsize;
      const used = total - free;
      infra.server.disk_total = `${(total / 1024 / 1024 / 1024).toFixed(1)}G`;
      infra.server.disk_used = `${(used / 1024 / 1024 / 1024).toFixed(1)}G`;
      infra.server.disk_available = `${(free / 1024 / 1024 / 1024).toFixed(1)}G`;
      infra.server.disk_usage_percent = `${Math.round((used / total) * 100)}%`;
    }
  } catch {}

  // Services status
  infra.services.push({ name: "FlowForge API", status: "running", port: process.env.PORT || 3000 });
  infra.services.push({ name: "SQLite Database", status: "connected" });

  // Database stats
  try {
    const users = db.prepare("SELECT COUNT(*) n FROM users").get().n;
    const projects = db.prepare("SELECT COUNT(*) n FROM projects").get().n;
    const tasks = db.prepare("SELECT COUNT(*) n FROM tasks").get().n;
    infra.database.users = users;
    infra.database.projects = projects;
    infra.database.tasks = tasks;
  } catch {}

  res.json(infra);
});

module.exports = router;
