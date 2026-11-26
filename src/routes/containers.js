const express = require("express");
const db = require("../db");
const { logActivity } = require("../helpers");
const {
  checkDockerAvailable,
  listContainers,
  performContainerAction,
  getContainerLogs,
  inspectContainer,
} = require("../docker");

const router = express.Router();
const SAFE_CONTAINER_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

function validContainerId(id) {
  return typeof id === "string" && SAFE_CONTAINER_ID.test(id);
}

// ── GET /api/containers/status ──────────────────────────────────────────────
router.get("/status", async (_req, res) => {
  const status = await checkDockerAvailable();
  res.json({
    available: status.available,
    message: status.available
      ? `Docker is running (${status.info || status.method})`
      : "Docker is not available. Ensure Docker Desktop is running or socket is accessible.",
  });
});

// ── GET /api/containers ─────────────────────────────────────────────────────
router.get("/", async (_req, res, next) => {
  try {
    const result = await listContainers(true);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ── POST /api/containers/:id/:action ────────────────────────────────────────
router.post("/:id/:action", async (req, res, next) => {
  const { id, action } = req.params;
  if (!validContainerId(id)) {
    return res.status(400).json({ error: "Invalid container ID." });
  }

  const allowed = ["start", "stop", "restart"];
  if (!allowed.includes(action)) {
    return res.status(400).json({ error: "Invalid action. Allowed: start, stop, restart." });
  }

  try {
    await performContainerAction(id, action);
    logActivity(
      db,
      req.user.id,
      `container_${action}`,
      `${action.charAt(0).toUpperCase() + action.slice(1)}ed container ${id.slice(0, 12)}`,
      "",
      "container",
      null
    );
    res.json({ success: true, message: `Container ${action}ed successfully.` });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ error: err.message || `Failed to ${action} container.` });
  }
});

// ── GET /api/containers/:id/logs ────────────────────────────────────────────
router.get("/:id/logs", async (req, res, next) => {
  const { id } = req.params;
  if (!validContainerId(id)) {
    return res.status(400).json({ error: "Invalid container ID." });
  }

  const tail = Math.max(1, Math.min(Number(req.query.tail) || 100, 500));
  try {
    const logs = await getContainerLogs(id, tail);
    res.json({ logs });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ error: err.message || "Failed to get container logs." });
  }
});

// ── GET /api/containers/:id/inspect ─────────────────────────────────────────
router.get("/:id/inspect", async (req, res, next) => {
  const { id } = req.params;
  if (!validContainerId(id)) {
    return res.status(400).json({ error: "Invalid container ID." });
  }

  try {
    const info = await inspectContainer(id);
    res.json({ info });
  } catch (err) {
    const status = err.statusCode || 500;
    res.status(status).json({ error: err.message || "Failed to inspect container." });
  }
});

module.exports = router;
