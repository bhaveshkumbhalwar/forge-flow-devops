const express = require("express");
const os = require("os");
const { execSync } = require("child_process");
const db = require("../db");

const router = express.Router();

// Infrastructure overview
router.get("/", (req, res) => {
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
    docker: { available: false, version: null, containers_running: 0, containers_total: 0 },
    node: { version: process.version, pid: process.pid },
    database: { type: "SQLite", status: "connected" },
    services: [],
    terraform: { available: false, version: null },
  };

  // Check Docker
  try {
    const dockerVersion = execSync("docker --version", { timeout: 5000, encoding: "utf8" }).trim();
    infra.docker.available = true;
    infra.docker.version = dockerVersion;
    try {
      const psOutput = execSync("docker ps -q", { timeout: 5000, encoding: "utf8" });
      infra.docker.containers_running = psOutput.trim().split("\n").filter(Boolean).length;
      const psAllOutput = execSync("docker ps -aq", { timeout: 5000, encoding: "utf8" });
      infra.docker.containers_total = psAllOutput.trim().split("\n").filter(Boolean).length;
    } catch {}
  } catch {}

  // Check Terraform
  try {
    const tfVersion = execSync("terraform --version -json", { timeout: 5000, encoding: "utf8" });
    const tfInfo = JSON.parse(tfVersion);
    infra.terraform.available = true;
    infra.terraform.version = tfInfo.terraform_version;
  } catch {
    try {
      const tfVersion = execSync("terraform --version", { timeout: 5000, encoding: "utf8" });
      infra.terraform.available = true;
      infra.terraform.version = tfVersion.trim().split("\n")[0];
    } catch {}
  }

  // Check disk usage
  try {
    const dfOutput = execSync("df -h / | tail -1", { timeout: 5000, encoding: "utf8" });
    const parts = dfOutput.trim().split(/\s+/);
    if (parts.length >= 5) {
      infra.server.disk_total = parts[1];
      infra.server.disk_used = parts[2];
      infra.server.disk_available = parts[3];
      infra.server.disk_usage_percent = parts[4];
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
