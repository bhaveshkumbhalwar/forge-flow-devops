require("dotenv").config();
const express = require("express");
const session = require("express-session");
const path = require("path");
const os = require("os");
const db = require("./src/db");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const VERSION = process.env.APP_VERSION || "1.0.0";

app.disable("x-powered-by");
app.use(express.json({ limit: "100kb" }));
app.use(express.urlencoded({ extended: false }));
app.use(
  session({
    name: "taskflow.sid",
    secret: process.env.SESSION_SECRET || "local-dev-secret-change-this",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.COOKIE_SECURE === "true",
      maxAge: 8 * 60 * 60 * 1000,
    },
  })
);
app.use(express.static(path.join(__dirname, "public")));

// ── Prometheus Metrics Instrumentation ───────────────────────────────────
const { metricsMiddleware, getMetrics } = require("./src/metrics");
app.use(metricsMiddleware);

// ── Auth middleware ──────────────────────────────────────────────────────
const { userFor } = require("./src/routes/auth");

function auth(req, res, next) {
  const user = userFor(req);
  if (!user) return res.status(401).json({ error: "Please log in first." });
  req.user = user;
  next();
}

// ── Health / info endpoints (no auth) ────────────────────────────────────
app.get("/api/health", (_req, res) =>
  res.json({ status: "healthy", version: VERSION, uptimeSeconds: Math.floor(process.uptime()) })
);
app.get("/api/ready", (_req, res) => {
  try {
    db.prepare("SELECT 1").get();
    res.json({ status: "ready" });
  } catch {
    res.status(503).json({ status: "not_ready" });
  }
});
app.get("/api/info", (_req, res) =>
  res.json({
    name: "FlowForge",
    version: VERSION,
    environment: process.env.NODE_ENV || "development",
    nodeVersion: process.version,
    hostname: os.hostname(),
  })
);
app.get("/api/metrics", async (_req, res, next) => {
  try {
    const { metrics, contentType } = await getMetrics();
    res.type(contentType).send(metrics);
  } catch (err) {
    next(err);
  }
});
app.get("/metrics", async (_req, res, next) => {
  try {
    const { metrics, contentType } = await getMetrics();
    res.type(contentType).send(metrics);
  } catch (err) {
    next(err);
  }
});

// ── Overview stats (auth required) ───────────────────────────────────────
app.get("/api/overview", auth, (req, res) => {
  const userId = req.user.id;
  const projects = db.prepare("SELECT COUNT(*) n FROM projects WHERE user_id=?").get(userId).n;
  const tasks = db.prepare("SELECT COUNT(*) n FROM tasks t JOIN projects p ON p.id=t.project_id WHERE p.user_id=?").get(userId).n;
  const activePipelines = db.prepare("SELECT COUNT(*) n FROM pipeline_runs pr JOIN pipelines pl ON pl.id=pr.pipeline_id WHERE pl.user_id=? AND pr.status IN ('pending','running')").get(userId).n;
  const successDeploys = db.prepare("SELECT COUNT(*) n FROM deployments WHERE user_id=? AND status='success'").get(userId).n;
  const failedDeploys = db.prepare("SELECT COUNT(*) n FROM deployments WHERE user_id=? AND status='failed'").get(userId).n;
  const activeIncidents = db.prepare("SELECT COUNT(*) n FROM incidents WHERE user_id=? AND status!='resolved'").get(userId).n;
  const recentActivity = db.prepare("SELECT * FROM activity_log WHERE user_id=? ORDER BY created_at DESC LIMIT 15").all(userId);

  res.json({
    stats: { projects, tasks, activePipelines, successDeploys, failedDeploys, activeIncidents },
    recentActivity,
  });
});

// ── Mount routes ─────────────────────────────────────────────────────────
app.use("/api/auth", require("./src/routes/auth"));
app.use("/api/projects", auth, require("./src/routes/projects"));
app.use("/api/tasks", auth, require("./src/routes/tasks"));
app.use("/api/github", auth, require("./src/routes/github"));
app.use("/api/pipelines", auth, require("./src/routes/pipelines"));
app.use("/api/deployments", auth, require("./src/routes/deployments"));
app.use("/api/containers", auth, require("./src/routes/containers"));
app.use("/api/monitoring", auth, require("./src/routes/monitoring"));
app.use("/api/incidents", auth, require("./src/routes/incidents"));
app.use("/api/infrastructure", auth, require("./src/routes/infrastructure"));
app.use("/api/analytics", auth, require("./src/routes/analytics"));
app.use("/api/settings", auth, require("./src/routes/settings"));

// ── Fallbacks ────────────────────────────────────────────────────────────
app.use("/api", (req, res) => res.status(404).json({ error: "API route not found." }));
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: "Internal server error." });
});

// ── Start ────────────────────────────────────────────────────────────────
if (require.main === module) {
  const server = app.listen(PORT, "0.0.0.0", () =>
    console.log(`FlowForge running at http://localhost:${PORT}`)
  );
  const shutdown = () =>
    server.close(() => {
      db.close();
      process.exit(0);
    });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = app;
