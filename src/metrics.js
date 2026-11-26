const client = require("prom-client");
const os = require("os");
const db = require("./db");

// ── Prometheus Registry ──────────────────────────────────────────────────────
const registry = new client.Registry();

// Default Node.js system and process metrics
client.collectDefaultMetrics({
  register: registry,
  prefix: "flowforge_",
  labels: { app: "flowforge" },
});

// ── HTTP Metrics ─────────────────────────────────────────────────────────────
const httpRequestsTotal = new client.Counter({
  name: "http_requests_total",
  help: "Total number of HTTP requests processed by FlowForge",
  labelNames: ["method", "route", "status_code"],
  registers: [registry],
});

const httpRequestDurationSeconds = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "Duration of HTTP requests in seconds",
  labelNames: ["method", "route", "status_code"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
  registers: [registry],
});

const httpRequestsInFlight = new client.Gauge({
  name: "http_requests_in_flight",
  help: "Number of active HTTP requests currently being served",
  labelNames: ["method"],
  registers: [registry],
});

// ── FlowForge Application & Business Metrics ─────────────────────────────────
const uptimeSecondsGauge = new client.Gauge({
  name: "flowforge_uptime_seconds",
  help: "FlowForge process uptime in seconds",
  registers: [registry],
});

const memoryRssBytesGauge = new client.Gauge({
  name: "flowforge_memory_rss_bytes",
  help: "Resident set size memory in bytes",
  registers: [registry],
});

const usersTotalGauge = new client.Gauge({
  name: "flowforge_users_total",
  help: "Total registered FlowForge users",
  registers: [registry],
});

const projectsTotalGauge = new client.Gauge({
  name: "flowforge_projects_total",
  help: "Total projects created in FlowForge",
  registers: [registry],
});

const tasksTotalGauge = new client.Gauge({
  name: "flowforge_tasks_total",
  help: "Total tasks created in FlowForge",
  registers: [registry],
});

const pipelinesTotalGauge = new client.Gauge({
  name: "flowforge_pipelines_total",
  help: "Total pipelines configured",
  registers: [registry],
});

const pipelineRunsTotalGauge = new client.Gauge({
  name: "flowforge_pipeline_runs_total",
  help: "Total pipeline execution runs by status",
  labelNames: ["status"],
  registers: [registry],
});

const deploymentsTotalGauge = new client.Gauge({
  name: "flowforge_deployments_total",
  help: "Total deployments by status",
  labelNames: ["status"],
  registers: [registry],
});

const incidentsTotalGauge = new client.Gauge({
  name: "flowforge_incidents_total",
  help: "Total incidents by status and severity",
  labelNames: ["status", "severity"],
  registers: [registry],
});

// ── In-Memory Statistics Buffer for UI ───────────────────────────────────────
const httpStats = {
  totalRequests: 0,
  successfulRequests: 0,
  clientErrors: 0,
  serverErrors: 0,
  totalDurationMs: 0,
  recentRequests: [],
  startedAt: Date.now(),
};

function recordRequestSample(durationSeconds, statusCode) {
  const durationMs = durationSeconds * 1000;
  httpStats.totalRequests++;
  httpStats.totalDurationMs += durationMs;

  if (statusCode >= 500) {
    httpStats.serverErrors++;
  } else if (statusCode >= 400) {
    httpStats.clientErrors++;
  } else {
    httpStats.successfulRequests++;
  }

  httpStats.recentRequests.push({
    timestamp: Date.now(),
    durationMs,
    statusCode,
  });

  if (httpStats.recentRequests.length > 50) {
    httpStats.recentRequests.shift();
  }
}

// ── Route Normalization to Prevent Cardinality Explosion ────────────────────
function normalizeRoute(req) {
  if (req.route && req.route.path) {
    let baseUrl = req.baseUrl || "";
    let routePath = req.route.path;
    if (typeof routePath !== "string") routePath = String(routePath);
    return `${baseUrl}${routePath}`;
  }

  const url = (req.originalUrl || req.url || "").split("?")[0];
  if (!url) return "unknown";

  if (url.endsWith(".css") || url.endsWith(".js") || url.endsWith(".png") || url.endsWith(".ico") || url.endsWith(".svg")) {
    return "/static";
  }

  return url
    .replace(/\/api\/projects\/\d+/g, "/api/projects/:id")
    .replace(/\/api\/tasks\/\d+/g, "/api/tasks/:id")
    .replace(/\/api\/pipelines\/\d+\/runs\/\d+\/(retry|cancel)/g, "/api/pipelines/:id/runs/:runId/$1")
    .replace(/\/api\/pipelines\/\d+\/runs\/\d+/g, "/api/pipelines/:id/runs/:runId")
    .replace(/\/api\/pipelines\/\d+\/runs/g, "/api/pipelines/:id/runs")
    .replace(/\/api\/pipelines\/\d+\/run/g, "/api/pipelines/:id/run")
    .replace(/\/api\/pipelines\/runs\/\d+\/logs/g, "/api/pipelines/runs/:runId/logs")
    .replace(/\/api\/pipelines\/runs\/\d+/g, "/api/pipelines/runs/:runId")
    .replace(/\/api\/pipelines\/\d+/g, "/api/pipelines/:id")
    .replace(/\/api\/deployments\/\d+\/(retry|rollback)/g, "/api/deployments/:id/$1")
    .replace(/\/api\/deployments\/\d+/g, "/api/deployments/:id")
    .replace(/\/api\/containers\/[a-zA-Z0-9_-]+\/(logs|inspect|start|stop|restart)/g, "/api/containers/:id/$1")
    .replace(/\/api\/github\/repos\/\d+/g, "/api/github/repos/:id")
    .replace(/\/api\/incidents\/\d+\/notes/g, "/api/incidents/:id/notes")
    .replace(/\/api\/incidents\/\d+/g, "/api/incidents/:id")
    .replace(/\/api\/settings\/[a-zA-Z0-9_-]+/g, "/api/settings/:key");
}

// ── Express Middleware ───────────────────────────────────────────────────────
function metricsMiddleware(req, res, next) {
  const isMetrics = req.path === "/api/metrics" || req.path === "/metrics";
  if (isMetrics) return next();

  const startNs = process.hrtime.bigint();
  const method = req.method;
  httpRequestsInFlight.inc({ method });

  res.on("finish", () => {
    httpRequestsInFlight.dec({ method });
    const durationNs = process.hrtime.bigint() - startNs;
    const durationSeconds = Number(durationNs) / 1e9;
    const statusCode = String(res.statusCode);
    const route = normalizeRoute(req);

    httpRequestsTotal.inc({ method, route, status_code: statusCode });
    httpRequestDurationSeconds.observe({ method, route, status_code: statusCode }, durationSeconds);
    recordRequestSample(durationSeconds, res.statusCode);
  });

  next();
}

// ── Collect and Format Prometheus Metrics ───────────────────────────────────
async function getMetrics() {
  // Update gauges from database
  try {
    uptimeSecondsGauge.set(process.uptime());
    memoryRssBytesGauge.set(process.memoryUsage().rss);

    const users = db.prepare("SELECT COUNT(*) n FROM users").get().n;
    usersTotalGauge.set(users);

    const projects = db.prepare("SELECT COUNT(*) n FROM projects").get().n;
    projectsTotalGauge.set(projects);

    const tasks = db.prepare("SELECT COUNT(*) n FROM tasks").get().n;
    tasksTotalGauge.set(tasks);

    const pipelines = db.prepare("SELECT COUNT(*) n FROM pipelines").get().n;
    pipelinesTotalGauge.set(pipelines);

    // Pipeline runs breakdown
    const runs = db.prepare("SELECT status, COUNT(*) n FROM pipeline_runs GROUP BY status").all();
    ["pending", "running", "success", "failed", "cancelled"].forEach(status => {
      const found = runs.find(r => r.status === status);
      pipelineRunsTotalGauge.set({ status }, found ? found.n : 0);
    });

    // Deployments breakdown
    const deploys = db.prepare("SELECT status, COUNT(*) n FROM deployments GROUP BY status").all();
    ["pending", "running", "success", "failed", "rolled_back"].forEach(status => {
      const found = deploys.find(d => d.status === status);
      deploymentsTotalGauge.set({ status }, found ? found.n : 0);
    });

    // Incidents breakdown
    const incidents = db.prepare("SELECT status, severity, COUNT(*) n FROM incidents GROUP BY status, severity").all();
    ["open", "investigating", "resolved"].forEach(status => {
      ["low", "medium", "high", "critical"].forEach(severity => {
        const found = incidents.find(i => i.status === status && i.severity === severity);
        incidentsTotalGauge.set({ status, severity }, found ? found.n : 0);
      });
    });
  } catch (err) {
    // Database query error shouldn't halt metric output
  }

  return {
    metrics: await registry.metrics(),
    contentType: registry.contentType,
  };
}

function getSummaryStats() {
  const avgDurationMs = httpStats.totalRequests > 0
    ? Math.round(httpStats.totalDurationMs / httpStats.totalRequests)
    : 0;

  const errorRatePercent = httpStats.totalRequests > 0
    ? parseFloat((((httpStats.clientErrors + httpStats.serverErrors) / httpStats.totalRequests) * 100).toFixed(1))
    : 0;

  const uptimeSec = Math.floor(process.uptime());
  const rps = httpStats.totalRequests > 0 && uptimeSec > 0
    ? parseFloat((httpStats.totalRequests / uptimeSec).toFixed(2))
    : 0;

  return {
    totalRequests: httpStats.totalRequests,
    successfulRequests: httpStats.successfulRequests,
    clientErrors: httpStats.clientErrors,
    serverErrors: httpStats.serverErrors,
    errorRatePercent,
    avgDurationMs,
    requestsPerSecond: rps,
    activeRequests: 0,
    timestamp: new Date().toISOString(),
  };
}

module.exports = {
  registry,
  metricsMiddleware,
  getMetrics,
  getSummaryStats,
  normalizeRoute,
};
