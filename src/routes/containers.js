const express = require("express");
const { execFileSync } = require("child_process");
const db = require("../db");
const { logActivity } = require("../helpers");

const router = express.Router();
const SAFE_CONTAINER_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

function validContainerId(id) {
  return typeof id === "string" && SAFE_CONTAINER_ID.test(id);
}

function dockerAvailable() {
  try {
    execFileSync("docker", ["info"], { timeout: 5000, stdio: "pipe" });
    return true;
  } catch {
    return false;
  }
}

function getContainers(all = true) {
  try {
    const args = all
      ? ["ps", "-a", "--format", "{{json .}}"]
      : ["ps", "--format", "{{json .}}"];
    const output = execFileSync("docker", args, { timeout: 10000, encoding: "utf8" });
    return output.trim().split("\n").filter(Boolean).map(line => {
      const c = JSON.parse(line);
      return {
        id: c.ID,
        name: c.Names,
        image: c.Image,
        status: c.Status,
        state: c.State,
        ports: c.Ports,
        created: c.CreatedAt,
        size: c.Size || "",
      };
    });
  } catch {
    return [];
  }
}

function getContainerStats() {
  try {
    const output = execFileSync("docker", ["stats", "--no-stream", "--format", "{{json .}}"], {
      timeout: 15000,
      encoding: "utf8",
    });
    const stats = {};
    output.trim().split("\n").filter(Boolean).forEach(line => {
      const s = JSON.parse(line);
      stats[s.ID] = { cpu: s.CPUPerc, memory: s.MemUsage, memPercent: s.MemPerc, net: s.NetIO, block: s.BlockIO };
    });
    return stats;
  } catch {
    return {};
  }
}

// Docker status
router.get("/status", (_req, res) => {
  const available = dockerAvailable();
  res.json({
    available,
    message: available ? "Docker is running" : "Docker is not available. Ensure Docker Desktop is running.",
  });
});

// List containers
router.get("/", (_req, res) => {
  if (!dockerAvailable()) return res.json({ available: false, containers: [], message: "Docker is not available." });

  const containers = getContainers(true);
  const stats = getContainerStats();
  const enriched = containers.map(c => ({ ...c, stats: stats[c.id] || null }));

  res.json({ available: true, containers: enriched });
});

// Container action
router.post("/:id/:action", (req, res) => {
  const { id, action } = req.params;
  if (!validContainerId(id)) return res.status(400).json({ error: "Invalid container ID." });

  const allowed = ["start", "stop", "restart"];
  if (!allowed.includes(action)) return res.status(400).json({ error: "Invalid action. Allowed: start, stop, restart." });
  if (!dockerAvailable()) return res.status(503).json({ error: "Docker is not available." });

  try {
    execFileSync("docker", ["inspect", id], { timeout: 5000, stdio: "pipe" });
  } catch {
    return res.status(404).json({ error: "Container not found." });
  }

  try {
    execFileSync("docker", [action, id], { timeout: 30000, encoding: "utf8" });
    logActivity(db, req.user.id, `container_${action}`, `${action.charAt(0).toUpperCase() + action.slice(1)}ed container ${id.slice(0, 12)}`, "", "container", null);
    res.json({ success: true, message: `Container ${action}ed successfully.` });
  } catch (e) {
    res.status(500).json({ error: `Failed to ${action} container: ${e.message}` });
  }
});

// Container logs
router.get("/:id/logs", (req, res) => {
  const { id } = req.params;
  if (!validContainerId(id)) return res.status(400).json({ error: "Invalid container ID." });
  if (!dockerAvailable()) return res.status(503).json({ error: "Docker is not available." });

  const tail = Math.max(1, Math.min(Number(req.query.tail) || 100, 500));
  try {
    const logs = execFileSync("docker", ["logs", "--tail", String(tail), id], { timeout: 10000, encoding: "utf8" });
    res.json({ logs });
  } catch (e) {
    res.status(500).json({ error: `Failed to get logs: ${e.message}` });
  }
});

// Container inspect
router.get("/:id/inspect", (req, res) => {
  const { id } = req.params;
  if (!validContainerId(id)) return res.status(400).json({ error: "Invalid container ID." });
  if (!dockerAvailable()) return res.status(503).json({ error: "Docker is not available." });

  try {
    const output = execFileSync("docker", ["inspect", id], { timeout: 10000, encoding: "utf8" });
    const info = JSON.parse(output);
    res.json({ info: info[0] || {} });
  } catch (e) {
    res.status(500).json({ error: `Failed to inspect container: ${e.message}` });
  }
});

module.exports = router;
