const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "flowforge-test-"));

process.env.DATA_DIR = tempDir;
process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "test-only-secret-for-flowforge-12345";

const app = require("../server");
const db = require("../src/db");

let server;
let baseUrl;
let cookie = "";

async function request(urlPath, opts = {}) {
  const headers = {
    ...(opts.body ? { "Content-Type": "application/json" } : {}),
    ...(cookie ? { Cookie: cookie } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch(`${baseUrl}${urlPath}`, { ...opts, headers });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  const body = res.status === 204 ? null : await res.json().catch(() => null);
  return { status: res.status, body, res };
}

before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve, reject) => {
      server.close(error => (error ? reject(error) : resolve()));
    });
  }
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("health, readiness, info, and metrics endpoints work", async () => {
  const health = await request("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.status, "healthy");

  const ready = await request("/api/ready");
  assert.equal(ready.status, 200);
  assert.equal(ready.body.status, "ready");

  const info = await request("/api/info");
  assert.equal(info.status, 200);
  assert.equal(info.body.name, "FlowForge");

  const metricsRes = await fetch(`${baseUrl}/api/metrics`);
  assert.equal(metricsRes.status, 200);
  const metricsText = await metricsRes.text();
  assert.match(metricsText, /flowforge_uptime_seconds/);
  assert.match(metricsText, /flowforge_pipelines_total/);
});

test("protected endpoints require authentication", async () => {
  for (const p of ["/api/projects", "/api/pipelines", "/api/deployments", "/api/containers", "/api/incidents", "/api/analytics"]) {
    const start = Date.now();
    const r = await request(p);
    const duration = Date.now() - start;
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "Please log in first.");
    assert.ok(duration < 250, `${p} should reject immediately without blocking event loop (took ${duration}ms)`);
  }
});

test("registration rejects an invalid email", async () => {
  const r = await request("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name: "Test User", email: "not-an-email", password: "test-password-123" }),
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "Enter a valid email address.");
});

test("register, login, and seed default environments", async () => {
  const reg = await request("/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ name: "Alice DevOps", email: "alice@example.com", password: "password123" }),
  });
  assert.equal(reg.status, 201);
  assert.equal(reg.body.user.email, "alice@example.com");

  const envs = await request("/api/deployments/environments");
  assert.equal(envs.status, 200);
  assert.equal(envs.body.environments.length, 3);
  assert.deepEqual(
    envs.body.environments.map(e => e.slug),
    ["development", "staging", "production"]
  );
});

test("projects and tasks CRUD + overview stats", async () => {
  const p = await request("/api/projects", {
    method: "POST",
    body: JSON.stringify({ name: "Core Platform", description: "Main DevOps project" }),
  });
  assert.equal(p.status, 201);
  const projectId = p.body.project.id;

  const getP = await request(`/api/projects/${projectId}`);
  assert.equal(getP.status, 200);
  assert.equal(getP.body.project.name, "Core Platform");

  const t = await request("/api/tasks", {
    method: "POST",
    body: JSON.stringify({ projectId, title: "Configure CI", priority: "high" }),
  });
  assert.equal(t.status, 201);
  const taskId = t.body.task.id;

  const getT = await request(`/api/tasks/${taskId}`);
  assert.equal(getT.status, 200);
  assert.equal(getT.body.task.title, "Configure CI");

  const upd = await request(`/api/tasks/${taskId}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "done" }),
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.task.status, "done");

  const ov = await request("/api/overview");
  assert.equal(ov.status, 200);
  assert.equal(ov.body.stats.projects, 1);
  assert.equal(ov.body.stats.tasks, 1);
  assert.ok(ov.body.recentActivity.length >= 2);
});

test("GitHub status, encryption, validation, and disconnect", async () => {
  const { encrypt, decrypt } = require("../src/routes/github");
  
  // 1. Verify AES-256 token encryption and decryption
  const secretToken = "ghp_TestSecretToken1234567890abcdef";
  const encrypted = encrypt(secretToken);
  assert.notEqual(encrypted, secretToken);
  assert.ok(encrypted.includes(":"));
  const decrypted = decrypt(encrypted);
  assert.equal(decrypted, secretToken);

  // 2. Initial status: disconnected
  const st = await request("/api/github/status");
  assert.equal(st.status, 200);
  assert.equal(st.body.connected, false);

  // 3. Reject empty or invalid token lengths
  const badConn = await request("/api/github/connect", {
    method: "POST",
    body: JSON.stringify({ token: "" }),
  });
  assert.equal(badConn.status, 400);

  const shortToken = await request("/api/github/connect", {
    method: "POST",
    body: JSON.stringify({ token: "123" }),
  });
  assert.equal(shortToken.status, 400);

  // 4. Searching repos when not connected fails with 400
  const searchUnauth = await request("/api/github/search-repos");
  assert.equal(searchUnauth.status, 400);

  // 5. Simulate connected state in DB to test status reporting and repository linking
  const aliceId = db.prepare("SELECT id FROM users WHERE email='alice@example.com'").get().id;
  db.prepare(`
    INSERT INTO github_connections(user_id, token_enc, username, avatar_url, scopes)
    VALUES(?, ?, 'octocat', 'https://github.com/images/error/octocat_happy.gif', 'repo, read:user')
    ON CONFLICT(user_id) DO UPDATE SET token_enc=excluded.token_enc
  `).run(aliceId, encrypted);

  // Status now shows connected with username & scopes
  const stConnected = await request("/api/github/status");
  assert.equal(stConnected.status, 200);
  assert.equal(stConnected.body.connected, true);
  assert.equal(stConnected.body.username, "octocat");
  assert.equal(stConnected.body.scopes, "repo, read:user");

  // Add a repository manually for Alice
  db.prepare(`
    INSERT INTO repositories(user_id, github_id, full_name, name, description, html_url, default_branch, private, language)
    VALUES(?, 1296269, 'octocat/Hello-World', 'Hello-World', 'My first repo', 'https://github.com/octocat/Hello-World', 'main', 0, 'JavaScript')
  `).run(aliceId);

  const repos = await request("/api/github/repos");
  assert.equal(repos.status, 200);
  assert.equal(repos.body.repos.length, 1);
  assert.equal(repos.body.repos[0].name, "Hello-World");
  const repoId = repos.body.repos[0].id;

  // 6. Test Disconnect
  const disconn = await request("/api/github/disconnect", { method: "POST" });
  assert.equal(disconn.status, 200);
  assert.equal(disconn.body.connected, false);

  // Post-disconnect status should be false
  const stAfter = await request("/api/github/status");
  assert.equal(stAfter.body.connected, false);
});

test("pipelines CRUD, run, cancel, and delete", async () => {
  const pl = await request("/api/pipelines", {
    method: "POST",
    body: JSON.stringify({ name: "API Build", branch: "main" }),
  });
  assert.equal(pl.status, 201);
  const pipelineId = pl.body.pipeline.id;

  const patchPl = await request(`/api/pipelines/${pipelineId}`, {
    method: "PATCH",
    body: JSON.stringify({ name: "API Build V2" }),
  });
  assert.equal(patchPl.status, 200);
  assert.equal(patchPl.body.pipeline.name, "API Build V2");

  const run = await request(`/api/pipelines/${pipelineId}/run`, { method: "POST" });
  assert.equal(run.status, 201);
  assert.equal(run.body.stages.length, 5);
  const runId = run.body.run.id;

  // Direct run query & logs endpoint
  const runDirect = await request(`/api/pipelines/runs/${runId}`);
  assert.equal(runDirect.status, 200);
  assert.equal(runDirect.body.run.id, runId);

  const logs = await request(`/api/pipelines/runs/${runId}/logs`);
  assert.equal(logs.status, 200);
  assert.ok(typeof logs.body.logs === "string");

  // Pipeline runs list
  const runsList = await request(`/api/pipelines/${pipelineId}/runs`);
  assert.equal(runsList.status, 200);
  assert.equal(runsList.body.runs.length, 1);

  // Cancel while running or check detail
  await request(`/api/pipelines/${pipelineId}/runs/${runId}/cancel`, { method: "POST" });

  const detail = await request(`/api/pipelines/${pipelineId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.runs.length, 1);

  const del = await request(`/api/pipelines/${pipelineId}`, { method: "DELETE" });
  assert.equal(del.status, 204);
});

test("deployments safeguard for production and rollback", async () => {
  const envs = await request("/api/deployments/environments");
  const devEnv = envs.body.environments.find(e => e.slug === "development");
  const prodEnv = envs.body.environments.find(e => e.slug === "production");

  // Production without confirmation should fail with 400
  const unconfirmed = await request("/api/deployments", {
    method: "POST",
    body: JSON.stringify({ environment_id: prodEnv.id, version: "2.0.0" }),
  });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.require_confirmation, true);

  // Development deployment succeeds
  const dep = await request("/api/deployments", {
    method: "POST",
    body: JSON.stringify({ environment_id: devEnv.id, version: "1.0.1" }),
  });
  assert.equal(dep.status, 201);
  const depId = dep.body.deployment.id;

  const rb = await request(`/api/deployments/${depId}/rollback`, { method: "POST" });
  assert.equal(rb.status, 201);
  assert.equal(rb.body.deployment.triggered_by, "rollback");
});

test("containers endpoint handles availability and validates container IDs", async () => {
  const st = await request("/api/containers/status");
  assert.equal(st.status, 200);
  assert.equal(typeof st.body.available, "boolean");

  const badId = await request("/api/containers/bad;rm%20-rf/start", { method: "POST" });
  assert.equal(badId.status, 400);
  assert.equal(badId.body.error, "Invalid container ID.");
});

test("monitoring, infrastructure, incidents, analytics, and settings", async () => {
  const sys = await request("/api/monitoring/system");
  assert.equal(sys.status, 200);
  assert.ok(sys.body.cpu.cores >= 1);

  const checks = await request("/api/monitoring/health-checks");
  assert.equal(checks.status, 200);
  assert.ok(checks.body.checks.some(c => c.name === "SQLite Database" && c.status === "healthy"));

  const infra = await request("/api/infrastructure");
  assert.equal(infra.status, 200);
  assert.equal(infra.body.database.status, "connected");

  const inc = await request("/api/incidents", {
    method: "POST",
    body: JSON.stringify({ title: "High latency", severity: "high", description: "API > 2s" }),
  });
  assert.equal(inc.status, 201);
  const incId = inc.body.incident.id;

  const note = await request(`/api/incidents/${incId}/notes`, {
    method: "POST",
    body: JSON.stringify({ content: "Investigating DB queries" }),
  });
  assert.equal(note.status, 201);

  const resolve = await request(`/api/incidents/${incId}`, {
    method: "PATCH",
    body: JSON.stringify({ status: "resolved" }),
  });
  assert.equal(resolve.status, 200);
  assert.equal(resolve.body.incident.status, "resolved");
  assert.ok(resolve.body.incident.resolved_at);

  const ana = await request("/api/analytics?days=30");
  assert.equal(ana.status, 200);
  assert.equal(ana.body.incidents.resolved, 1);

  const prof = await request("/api/settings/profile", {
    method: "PATCH",
    body: JSON.stringify({ name: "Alice Updated" }),
  });
  assert.equal(prof.status, 200);
  assert.equal(prof.body.user.name, "Alice Updated");
});

test("Prometheus instrumentation, route normalization, and Alertmanager webhook", async () => {
  const { normalizeRoute, getSummaryStats } = require("../src/metrics");

  // 1. Test route normalization
  assert.equal(normalizeRoute({ originalUrl: "/api/projects/999" }), "/api/projects/:id");
  assert.equal(normalizeRoute({ originalUrl: "/api/tasks/123" }), "/api/tasks/:id");
  assert.equal(normalizeRoute({ originalUrl: "/api/pipelines/4/runs/88" }), "/api/pipelines/:id/runs/:runId");
  assert.equal(normalizeRoute({ originalUrl: "/api/deployments/10/rollback" }), "/api/deployments/:id/rollback");

  // 2. Query Prometheus metrics endpoint and check for HTTP metrics and default metrics
  const res = await fetch(`${baseUrl}/api/metrics`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /http_requests_total/);
  assert.match(text, /http_request_duration_seconds/);
  assert.match(text, /flowforge_uptime_seconds/);
  assert.match(text, /flowforge_projects_total/);

  // 3. Check /metrics alias
  const aliasRes = await fetch(`${baseUrl}/metrics`);
  assert.equal(aliasRes.status, 200);

  // 4. Test live HTTP statistics summary
  const summary = getSummaryStats();
  assert.equal(typeof summary.totalRequests, "number");
  assert.ok(summary.totalRequests >= 1);
  assert.equal(typeof summary.avgDurationMs, "number");

  // 5. Test Alertmanager webhook incident creation & auto-resolution
  const alertPayload = {
    alerts: [
      {
        status: "firing",
        labels: { alertname: "HighHttpErrorRate", severity: "high" },
        annotations: { summary: "High HTTP error rate", description: "5xx errors exceed 5%" },
        startsAt: new Date().toISOString(),
      },
    ],
  };

  const webhookFiring = await request("/api/monitoring/alerts/webhook", {
    method: "POST",
    body: JSON.stringify(alertPayload),
  });
  assert.equal(webhookFiring.status, 200);
  assert.equal(webhookFiring.body.incidents_created, 1);

  // Verify created incident in DB
  const alertInc = db.prepare("SELECT * FROM incidents WHERE title LIKE '%High HTTP error rate%' AND status != 'resolved'").get();
  assert.ok(alertInc);
  assert.equal(alertInc.severity, "high");

  // Fire resolved alert
  alertPayload.alerts[0].status = "resolved";
  const webhookResolved = await request("/api/monitoring/alerts/webhook", {
    method: "POST",
    body: JSON.stringify(alertPayload),
  });
  assert.equal(webhookResolved.status, 200);
  assert.equal(webhookResolved.body.incidents_resolved, 1);

  // Verify incident marked as resolved
  const resolvedInc = db.prepare("SELECT * FROM incidents WHERE id=?").get(alertInc.id);
  assert.equal(resolvedInc.status, "resolved");

  // 6. Validate configuration files exist and have valid syntax
  const promConfigContent = fs.readFileSync(path.join(__dirname, "../monitoring/prometheus/prometheus.yml"), "utf8");
  assert.ok(promConfigContent.includes("scrape_configs"));
  assert.ok(promConfigContent.includes("flowforge"));

  const dashboardContent = JSON.parse(fs.readFileSync(path.join(__dirname, "../monitoring/grafana/dashboards/flowforge-overview.json"), "utf8"));
  assert.equal(dashboardContent.uid, "flowforge-devops-overview");
  assert.ok(dashboardContent.panels.length >= 10);
});
