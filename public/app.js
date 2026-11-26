/* ───────────────────────────────────────────────────────────────────────
   FlowForge — DevOps Platform Frontend
   ─────────────────────────────────────────────────────────────────────── */
const $ = s => document.querySelector(s);
const state = {
  user: null, projects: [], tasks: [], view: "overview", authMode: "login",
  editingTask: null, repos: [], pipelines: [], deployments: [], incidents: [],
  environments: [], searchTimer: null, overviewData: null,
};

const statusLabels = { todo: "To do", in_progress: "In progress", done: "Done" };
const priorityLabels = { low: "Low", medium: "Medium", high: "High" };
const severityLabels = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const incidentStatusLabels = { open: "Open", investigating: "Investigating", monitoring: "Monitoring", resolved: "Resolved" };
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg, error = false) {
  const e = $("#toast"); e.textContent = msg; e.classList.toggle("error", error);
  e.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => e.classList.remove("show"), 3000);
}

async function api(url, opt = {}) {
  const headers = { ...(opt.body ? { "Content-Type": "application/json" } : {}), ...(opt.headers || {}) };
  const r = await fetch(url, { ...opt, headers });
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(Error(data.error || `Request failed (${r.status})`), { data });
  return data;
}

function timeAgo(dateStr) {
  if (!dateStr) return "";
  const diff = (Date.now() - new Date(dateStr + (dateStr.endsWith("Z") ? "" : "Z")).getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function fmtDuration(ms) {
  if (!ms) return "—";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function statusBadge(status, label) {
  const cls = { success: "green", healthy: "green", running: "blue", pending: "gray",
    failed: "red", cancelled: "gray", open: "red", investigating: "yellow",
    monitoring: "blue", resolved: "green", skipped: "gray",
    critical: "red", high: "orange", medium: "yellow", low: "green",
    rolled_back: "gray", unavailable: "gray", unhealthy: "red" }[status] || "gray";
  return `<span class="status-badge status-${cls}">${esc(label || status)}</span>`;
}

/* ── Auth ─────────────────────────────────────────────────────────────── */
function setAuthMode(mode) {
  state.authMode = mode; const signup = mode === "register";
  $("#auth-title").textContent = signup ? "Build your workspace." : "Get things moving.";
  $("#auth-subtitle").textContent = signup ? "Create an account and start building." : "Sign in to manage your projects and DevOps workflows.";
  $("#name-label").classList.toggle("hidden", !signup);
  $("#auth-name").required = signup;
  $("#auth-password").autocomplete = signup ? "new-password" : "current-password";
  $("#auth-submit").innerHTML = signup ? 'Create account <span>→</span>' : 'Sign in <span>→</span>';
  $("#auth-switch-text").textContent = signup ? "Already have an account?" : "New to FlowForge?";
  $("#auth-toggle").textContent = signup ? "Sign in" : "Create account";
}
function showAuth() { $("#auth-screen").classList.remove("hidden"); $("#app-shell").classList.add("hidden"); }
function showApp() {
  $("#auth-screen").classList.add("hidden"); $("#app-shell").classList.remove("hidden");
  $("#user-name").textContent = state.user.name; $("#user-email").textContent = state.user.email;
  $("#user-avatar").textContent = state.user.name[0].toUpperCase();
  $("#today-label").textContent = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" }).format(new Date());
}
$("#auth-toggle").onclick = () => setAuthMode(state.authMode === "login" ? "register" : "login");
$("#auth-form").onsubmit = async e => {
  e.preventDefault();
  const payload = { email: $("#auth-email").value, password: $("#auth-password").value };
  if (state.authMode === "register") payload.name = $("#auth-name").value;
  try {
    const d = await api(`/api/auth/${state.authMode}`, { method: "POST", body: JSON.stringify(payload) });
    state.user = d.user; showApp(); await refreshAll(); toast("Welcome to FlowForge!");
  } catch (err) { toast(err.message, true); }
};
$("#logout-btn").onclick = async () => { try { await api("/api/auth/logout", { method: "POST" }); } catch {} state.user = null; showAuth(); };

/* ── Data refresh ─────────────────────────────────────────────────────── */
async function refreshAll() {
  const [p, t, o] = await Promise.all([api("/api/projects"), api("/api/tasks"), api("/api/overview")]);
  state.projects = p.projects; state.tasks = t.tasks; state.overviewData = o;
  renderCurrentView();
  populateProjects();
  $("#nav-task-count").textContent = state.tasks.filter(t => t.status !== "done").length;
  if (o.stats) $("#nav-incident-count").textContent = o.stats.activeIncidents || 0;
  updateSidebarSystemStatus();
}

async function updateSidebarSystemStatus() {
  const dot = document.querySelector(".system-status .live-dot");
  const strong = document.querySelector(".system-status strong");
  const small = document.querySelector(".system-status small");
  if (!dot || !strong) return;

  try {
    const res = await fetch("/api/health");
    if (res.ok) {
      dot.style.background = "var(--success)";
      dot.style.boxShadow = "0 0 0 4px rgba(16,185,129,.18)";
      strong.textContent = "All systems operational";
      if (small) small.textContent = "FlowForge services";
    } else {
      dot.style.background = "var(--warn)";
      dot.style.boxShadow = "0 0 0 4px rgba(245,158,11,.18)";
      strong.textContent = "System degraded";
      if (small) small.textContent = "Click to inspect";
    }
  } catch {
    dot.style.background = "var(--danger)";
    dot.style.boxShadow = "0 0 0 4px rgba(239,68,68,.18)";
    strong.textContent = "Service unreachable";
    if (small) small.textContent = "Click to inspect";
  }
}

/* ── View routing ─────────────────────────────────────────────────────── */
const VIEWS = ["overview","projects","tasks","repositories","pipelines","deployments","containers","infrastructure","monitoring","incidents","analytics","settings"];
const VIEW_TITLES = { overview:"Overview", projects:"Projects", tasks:"Tasks", repositories:"Repositories", pipelines:"Pipelines", deployments:"Deployments", containers:"Containers", infrastructure:"Infrastructure", monitoring:"Monitoring", incidents:"Incidents & Alerts", analytics:"Analytics", settings:"Settings" };

function setView(v) {
  if (!VIEWS.includes(v)) return;
  state.view = v;
  document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === v));
  $("#breadcrumb-current").textContent = VIEW_TITLES[v] || v;
  renderCurrentView();
}

function renderCurrentView() {
  const page = $("#page-content");
  const renderers = {
    overview: renderOverview, projects: renderProjectsPage, tasks: renderTasksPage,
    repositories: renderReposPage, pipelines: renderPipelinesPage, deployments: renderDeploymentsPage,
    containers: renderContainersPage, infrastructure: renderInfraPage, monitoring: renderMonitoringPage,
    incidents: renderIncidentsPage, analytics: renderAnalyticsPage, settings: renderSettingsPage,
  };
  if (renderers[state.view]) renderers[state.view](page);
}

document.querySelectorAll(".nav-item[data-view]").forEach(b => b.onclick = () => setView(b.dataset.view));

const sidebarStatus = document.querySelector(".system-status");
if (sidebarStatus) {
  sidebarStatus.setAttribute("role", "button");
  sidebarStatus.setAttribute("tabindex", "0");
  sidebarStatus.setAttribute("title", "Click to view System Monitoring & Health Probes");
  sidebarStatus.onclick = () => setView("monitoring");
  sidebarStatus.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setView("monitoring");
    }
  };
}

/* ── Overview ─────────────────────────────────────────────────────────── */
function renderOverview(el) {
  const o = state.overviewData || { stats: {}, recentActivity: [] };
  const s = o.stats;
  el.innerHTML = `
    <div class="welcome-row"><div>
      <p class="eyebrow">DEVOPS DASHBOARD</p>
      <h1>Good work starts here<span class="orange">.</span></h1>
      <p class="muted">Your unified DevOps platform overview.</p>
    </div><button id="new-project-btn" class="btn secondary">＋ New project</button></div>
    <div class="stats-grid">
      ${statCard("Total projects", s.projects || 0, "▦", "orange-bg", "Projects in workspace")}
      ${statCard("Total tasks", s.tasks || 0, "☷", "", "Across all projects")}
      ${statCard("Active pipelines", s.activePipelines || 0, "⟿", "blue-bg", "Currently running")}
      ${statCard("Deployments ✓", s.successDeploys || 0, "▲", "green-bg", "Successful")}
      ${statCard("Failed deploys", s.failedDeploys || 0, "✕", "red-bg", "Need attention")}
      ${statCard("Active incidents", s.activeIncidents || 0, "⚠", s.activeIncidents > 0 ? "red-bg" : "", "Open incidents")}
    </div>
    <div class="content-grid">
      <section class="panel"><div class="panel-heading"><div><h2>Your projects</h2><p class="muted">Keep every initiative moving.</p></div></div>
        <div id="ov-project-cards" class="project-cards"></div></section>
      <section class="panel"><div class="panel-heading"><div><h2>Recent activity</h2><p class="muted">What's been happening.</p></div></div>
        <div id="ov-activity" class="activity-list"></div></section>
    </div>
    <section class="panel task-panel"><div class="panel-heading"><div><h2>Priority tasks</h2><p class="muted">The next things to focus on.</p></div></div>
      <div id="ov-priority"></div></section>`;

  // Project cards
  const cards = document.getElementById("ov-project-cards");
  cards.innerHTML = state.projects.length ? state.projects.slice(0, 4).map(p => `
    <article class="project-card"><div class="project-card-top"><div>
      <div class="project-title">${esc(p.name)}</div>
      <div class="project-desc">${esc(p.description || "No description")}</div>
    </div><span class="project-meta">${p.completed_count || 0}/${p.task_count || 0} tasks</span></div>
    <div class="progress-track"><div class="progress-fill" style="width:${p.progress || 0}%"></div></div>
    <div class="project-progress-label"><span>Progress</span><span>${p.progress || 0}%</span></div></article>`).join("") : emptyState("No projects yet", "Create your first project to get started.");

  // Activity
  const actEl = document.getElementById("ov-activity");
  const acts = o.recentActivity || [];
  actEl.innerHTML = acts.length ? acts.map(a => `<div class="activity-item">
    <span class="activity-icon">${activityIcon(a.type)}</span>
    <div class="activity-copy"><strong>${esc(a.title)}</strong><small>${timeAgo(a.created_at)}</small></div>
  </div>`).join("") : emptyState("No activity yet", "Actions will appear here.");

  // Priority tasks
  const priority = { high: 0, medium: 1, low: 2 };
  const open = state.tasks.filter(t => t.status !== "done").sort((a, b) => priority[a.priority] - priority[b.priority]).slice(0, 5);
  document.getElementById("ov-priority").innerHTML = open.length ? open.map(t => `
    <div class="priority-item"><span class="priority-line ${t.priority}"></span>
    <div class="priority-copy"><strong>${esc(t.title)}</strong><small>${esc(t.project_name)} · ${priorityLabels[t.priority]} priority</small></div></div>`).join("") : emptyState("All clear", "No pending tasks.");

  document.getElementById("new-project-btn").onclick = openProject;
}

function statCard(label, value, icon, cls, sub) {
  return `<article class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon ${cls}">${icon}</span></div><strong>${value}</strong><small>${sub}</small></article>`;
}

function activityIcon(type) {
  const icons = { project_created: "📁", project_updated: "📝", project_deleted: "🗑", task_created: "✅", task_updated: "✏️", task_deleted: "🗑",
    github_connected: "🔗", github_disconnected: "🔓", repo_connected: "📦", repo_disconnected: "📦",
    pipeline_created: "🔧", pipeline_started: "▶️", pipeline_success: "✅", pipeline_failed: "❌", pipeline_cancelled: "⏹",
    deployment_started: "🚀", deployment_success: "✅", deployment_failed: "❌", deployment_rollback: "↩️",
    incident_created: "🚨", incident_updated: "📋", settings_updated: "⚙️" };
  return icons[type] || "📌";
}

function emptyState(title, msg) {
  return `<div class="empty"><strong>${title}</strong>${msg}</div>`;
}

/* ── Projects page ────────────────────────────────────────────────────── */
function renderProjectsPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">WORKSPACE</p><h1>Projects<span class="orange">.</span></h1><p class="muted">Manage your project portfolio.</p></div>
    <button class="btn primary" id="pg-new-project">＋ New project</button></div>
    <div id="pg-projects" class="project-grid"></div>`;
  document.getElementById("pg-new-project").onclick = openProject;
  const grid = document.getElementById("pg-projects");
  grid.innerHTML = state.projects.length ? state.projects.map(p => `
    <article class="project-card"><div class="project-card-top"><div>
      <div class="project-title">${esc(p.name)}</div><div class="project-desc">${esc(p.description || "No description")}</div>
    </div><div class="row-actions"><button class="delete-button" data-delete-project="${p.id}" title="Delete">×</button></div></div>
    <div class="progress-track"><div class="progress-fill" style="width:${p.progress || 0}%"></div></div>
    <div class="project-progress-label"><span>${p.completed_count || 0}/${p.task_count || 0} tasks</span><span>${p.progress || 0}%</span></div></article>`).join("") : emptyState("No projects", "Create your first project.");
  grid.querySelectorAll("[data-delete-project]").forEach(b => b.onclick = async () => {
    if (!confirm("Delete this project and all its tasks?")) return;
    try { await api(`/api/projects/${b.dataset.deleteProject}`, { method: "DELETE" }); await refreshAll(); toast("Project deleted."); } catch (e) { toast(e.message, true); }
  });
}

/* ── Tasks page ───────────────────────────────────────────────────────── */
function renderTasksPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">MAKE PROGRESS VISIBLE</p><h1>All tasks<span class="orange">.</span></h1><p class="muted">Search, filter, and update your work.</p></div>
    <button id="tasks-new-btn" class="btn primary">＋ New task</button></div>
    <div class="filter-bar"><input id="task-search" type="search" placeholder="Search tasks…"><select id="filter-status"><option value="">All statuses</option><option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option></select>
    <select id="filter-priority"><option value="">All priorities</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div>
    <div class="panel board-panel"><div id="task-list"></div></div>`;
  document.getElementById("tasks-new-btn").onclick = () => openTask();
  renderTaskList();
  $("#task-search").oninput = () => { clearTimeout(state.searchTimer); state.searchTimer = setTimeout(renderTaskList, 150); };
  $("#filter-status").onchange = renderTaskList;
  $("#filter-priority").onchange = renderTaskList;
}

function renderTaskList() {
  let ts = [...state.tasks];
  const q = document.getElementById("task-search")?.value?.trim().toLowerCase() || "";
  const s = document.getElementById("filter-status")?.value || "";
  const p = document.getElementById("filter-priority")?.value || "";
  if (q) ts = ts.filter(t => `${t.title} ${t.description} ${t.project_name}`.toLowerCase().includes(q));
  if (s) ts = ts.filter(t => t.status === s);
  if (p) ts = ts.filter(t => t.priority === p);
  const listEl = document.getElementById("task-list");
  if (!listEl) return;
  listEl.innerHTML = taskTable(ts);
  wireTaskActions();
}

function taskTable(ts) {
  if (!ts.length) return emptyState("No tasks found", "Create a task or adjust your filters.");
  return `<table class="task-table"><thead><tr><th>TASK</th><th>PROJECT</th><th>PRIORITY</th><th>STATUS</th><th></th></tr></thead><tbody>${ts.map(t => `
    <tr><td class="task-title-cell">${esc(t.title)}<small>${esc(t.description)}</small></td><td>${esc(t.project_name)}</td>
    <td><span class="badge ${t.priority}">${priorityLabels[t.priority]}</span></td>
    <td><select class="small-select" data-status-task="${t.id}">${Object.entries(statusLabels).map(([v, l]) => `<option value="${v}" ${t.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></td>
    <td><div class="row-actions"><button class="icon-button" data-edit-task="${t.id}" title="Edit">✎</button><button class="delete-button" data-delete-task="${t.id}" title="Delete">×</button></div></td></tr>`).join("")}</tbody></table>`;
}

function wireTaskActions() {
  document.querySelectorAll("[data-status-task]").forEach(el => el.onchange = async () => {
    try { await api(`/api/tasks/${el.dataset.statusTask}`, { method: "PATCH", body: JSON.stringify({ status: el.value }) }); await refreshAll(); toast("Task updated."); } catch (e) { toast(e.message, true); }
  });
  document.querySelectorAll("[data-edit-task]").forEach(el => el.onclick = () => openTask(Number(el.dataset.editTask)));
  document.querySelectorAll("[data-delete-task]").forEach(el => el.onclick = async () => {
    const t = state.tasks.find(x => x.id === Number(el.dataset.deleteTask));
    if (!t || !confirm(`Delete "${t.title}"?`)) return;
    try { await api(`/api/tasks/${t.id}`, { method: "DELETE" }); await refreshAll(); toast("Task deleted."); } catch (e) { toast(e.message, true); }
  });
}

/* ── GitHub Modal & Connection Helpers ───────────────────────────────── */
function openGitHubModal() {
  $("#gh-token-input").value = "";
  $("#gh-token-input").type = "password";
  $("#gh-toggle-visibility").textContent = "SHOW";
  $("#gh-connect-error").classList.add("hidden");
  $("#gh-connect-error").textContent = "";
  $("#gh-submit-btn").disabled = false;
  $("#gh-submit-btn").textContent = "Verify & Connect";
  $("#github-modal").showModal();
}

$("#gh-toggle-visibility").onclick = () => {
  const inp = $("#gh-token-input");
  const isPass = inp.type === "password";
  inp.type = isPass ? "text" : "password";
  $("#gh-toggle-visibility").textContent = isPass ? "HIDE" : "SHOW";
};

$("#github-form").onsubmit = async (e) => {
  e.preventDefault();
  const token = $("#gh-token-input").value.trim();
  if (!token) return;

  const btn = $("#gh-submit-btn");
  const errBox = $("#gh-connect-error");
  btn.disabled = true;
  btn.textContent = "Verifying with GitHub…";
  errBox.classList.add("hidden");

  try {
    const res = await api("/api/github/connect", {
      method: "POST",
      body: JSON.stringify({ token })
    });
    $("#github-modal").close();
    toast(`GitHub connected successfully as @${res.username}!`);
    renderCurrentView();
  } catch (err) {
    errBox.textContent = err.message || "Failed to connect to GitHub. Check your token.";
    errBox.classList.remove("hidden");
    btn.disabled = false;
    btn.textContent = "Verify & Connect";
  }
};

const GH_ICON_SVG = `<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" style="display:inline-block;vertical-align:middle;"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0024 12c0-6.63-5.37-12-12-12z"/></svg>`;

/* ── Repositories page ────────────────────────────────────────────────── */
async function renderReposPage(el) {
  el.innerHTML = `
    <div class="welcome-row">
      <div>
        <p class="eyebrow">SOURCE CONTROL</p>
        <h1>Repositories<span class="orange">.</span></h1>
        <p class="muted">Connect your GitHub account, explore repositories, and track commits.</p>
      </div>
    </div>
    <div id="gh-status" class="panel" style="margin-bottom:16px;"><div class="loading">Checking GitHub connection…</div></div>
    <div id="gh-repos"></div>`;

  try {
    const status = await api("/api/github/status");
    const statusEl = document.getElementById("gh-status");

    if (status.connected) {
      statusEl.innerHTML = `
        <div style="display:flex;align-items:center;gap:14px;justify-content:space-between;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:12px;">
            ${status.avatar_url ? `<img src="${esc(status.avatar_url)}" style="width:40px;height:40px;border-radius:50%;border:2px solid var(--line);" alt="">` : `<div class="avatar" style="width:40px;height:40px;font-size:16px;">GH</div>`}
            <div>
              <div style="display:flex;align-items:center;gap:8px;">
                <strong style="font-size:15px;">Connected as @${esc(status.username)}</strong>
                <span class="status-badge status-green">Connected</span>
              </div>
              <small class="muted">
                ${status.scopes ? `Scopes: ${esc(status.scopes)} · ` : ""}Connected ${timeAgo(status.connected_at)}
              </small>
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn secondary" id="gh-refresh-btn" title="Refresh repositories from GitHub">↻ Refresh</button>
            <button class="btn primary" id="gh-search-btn">＋ Add / Sync Repository</button>
            <button class="btn secondary" id="gh-disconnect" style="color:var(--danger);border-color:var(--danger);">Disconnect</button>
          </div>
        </div>`;

      document.getElementById("gh-refresh-btn").onclick = async () => {
        toast("Refreshing repositories…");
        await loadRepos();
      };

      document.getElementById("gh-disconnect").onclick = async () => {
        if (!confirm("Disconnect GitHub? This clears stored connection tokens and untracks repositories from FlowForge.")) return;
        try {
          await api("/api/github/disconnect", { method: "POST" });
          renderCurrentView();
          toast("GitHub account disconnected.");
        } catch (e) {
          toast(e.message, true);
        }
      };

      document.getElementById("gh-search-btn").onclick = showRepoSearch;
      await loadRepos();
    } else {
      // Disconnected state
      statusEl.innerHTML = `
        <div style="display:flex;align-items:flex-start;gap:18px;flex-wrap:wrap;">
          <div style="padding:12px;background:var(--panel-soft);border:1px solid var(--line);border-radius:12px;color:var(--text);">
            ${GH_ICON_SVG}
          </div>
          <div style="flex:1;min-width:260px;">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
              <h3 style="margin:0;">GitHub Integration</h3>
              <span class="status-badge status-gray">Not connected</span>
            </div>
            <p class="muted" style="margin:0 0 14px;font-size:13px;line-height:1.5;">
              Connect your GitHub account using a Personal Access Token (PAT). Once connected, FlowForge will discover your repositories, track recent commits, and allow you to link repositories to 5-stage automated CI/CD pipelines.
            </p>
            <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">
              <button class="btn primary" id="gh-open-connect-btn">Connect GitHub</button>
              <a href="https://github.com/settings/tokens/new?scopes=repo,read:user&description=FlowForge+DevOps+Platform" target="_blank" rel="noreferrer" class="btn secondary" style="font-size:12px;">
                Generate PAT on GitHub ↗
              </a>
            </div>
            <div style="margin-top:16px;padding:12px 14px;background:var(--panel-soft);border:1px solid var(--line);border-radius:8px;font-size:12px;line-height:1.6;">
              <strong>Quick Setup Guide:</strong><br>
              1. Generate a classic PAT with <code>repo</code> and <code>read:user</code> scopes (or fine-grained PAT with repository read permissions).<br>
              2. Click <strong>Connect GitHub</strong> and paste your token.<br>
              3. Tokens are encrypted server-side with <strong>AES-256</strong> and never stored in browser localStorage.
            </div>
          </div>
        </div>`;

      document.getElementById("gh-open-connect-btn").onclick = openGitHubModal;
      document.getElementById("gh-repos").innerHTML = "";
    }
  } catch (e) {
    document.getElementById("gh-status").innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function loadRepos() {
  const reposEl = document.getElementById("gh-repos");
  reposEl.innerHTML = '<div class="loading">Loading connected repositories…</div>';

  try {
    const data = await api("/api/github/repos");
    state.repos = data.repos || [];

    if (!data.repos.length) {
      reposEl.innerHTML = `
        <div class="panel" style="text-align:center;padding:36px;">
          <h3 style="margin:0 0 8px;">No repositories connected</h3>
          <p class="muted" style="margin:0 0 16px;">Import repositories from your GitHub account to inspect commits and create CI/CD pipelines.</p>
          <button class="btn primary" id="gh-empty-add-btn">＋ Add Repository from GitHub</button>
        </div>`;
      document.getElementById("gh-empty-add-btn").onclick = showRepoSearch;
      return;
    }

    reposEl.innerHTML = `
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">Tracked Repositories (${data.repos.length})</h3>
            <p class="muted" style="margin:2px 0 0;font-size:12px;">Repositories synced with FlowForge for CI/CD workflows.</p>
          </div>
          <div style="display:flex;gap:8px;align-items:center;">
            <input id="gh-repo-filter" type="search" placeholder="Search repos…" style="padding:6px 10px;font-size:12px;border:1px solid var(--line);border-radius:6px;background:var(--panel-soft);">
            <select id="gh-vis-filter" class="small-select">
              <option value="">All visibility</option>
              <option value="public">Public only</option>
              <option value="private">Private only</option>
            </select>
          </div>
        </div>
        <div id="gh-repo-cards-container" class="repo-grid"></div>
      </div>`;

    const renderFilteredCards = () => {
      const q = (document.getElementById("gh-repo-filter")?.value || "").trim().toLowerCase();
      const vis = document.getElementById("gh-vis-filter")?.value || "";

      let filtered = data.repos;
      if (q) {
        filtered = filtered.filter(r => r.name.toLowerCase().includes(q) || r.full_name.toLowerCase().includes(q) || (r.description && r.description.toLowerCase().includes(q)));
      }
      if (vis === "public") filtered = filtered.filter(r => !r.private);
      if (vis === "private") filtered = filtered.filter(r => r.private);

      const container = document.getElementById("gh-repo-cards-container");
      if (!filtered.length) {
        container.innerHTML = '<div class="empty" style="grid-column: 1 / -1;">No repositories match the current filters.</div>';
        return;
      }

      container.innerHTML = filtered.map(r => `
        <div class="repo-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="min-width:0;flex:1;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>${esc(r.name)}</strong>
                ${r.private ? '<span class="status-badge status-gray">Private</span>' : '<span class="status-badge status-blue">Public</span>'}
                <span class="status-badge status-gray" title="Default branch">⎇ ${esc(r.default_branch || "main")}</span>
              </div>
              <small class="muted" style="display:block;margin-top:2px;">
                <a href="${esc(r.html_url)}" target="_blank" rel="noreferrer" style="color:var(--muted);text-decoration:none;">${esc(r.full_name)} ↗</a>
              </small>
            </div>
            <button class="delete-button" data-disconnect-repo="${r.id}" title="Untrack repository">×</button>
          </div>

          <p class="muted" style="margin:8px 0 0;font-size:12px;line-height:1.4;min-height:34px;">
            ${esc(r.description || "No description provided.")}
          </p>

          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:12px;padding-top:10px;border-top:1px solid var(--line);flex-wrap:wrap;gap:6px;">
            <small class="muted">${r.language ? `● ${esc(r.language)} · ` : ""}Updated ${timeAgo(r.connected_at)}</small>
            <div style="display:flex;gap:6px;">
              <button class="btn secondary" style="font-size:11px;padding:4px 8px;" data-pipeline-repo="${r.id}">＋ Pipeline</button>
              <button class="btn primary" style="font-size:11px;padding:4px 8px;" data-view-repo="${r.id}">Details →</button>
            </div>
          </div>
        </div>
      `).join("");

      container.querySelectorAll("[data-view-repo]").forEach(b => b.onclick = () => showRepoDetail(Number(b.dataset.viewRepo)));
      container.querySelectorAll("[data-pipeline-repo]").forEach(b => b.onclick = () => openPipeline(Number(b.dataset.pipelineRepo)));
      container.querySelectorAll("[data-disconnect-repo]").forEach(b => b.onclick = async () => {
        if (!confirm("Untrack this repository from FlowForge? This will not affect the repository on GitHub.")) return;
        try {
          await api(`/api/github/repos/${b.dataset.disconnectRepo}`, { method: "DELETE" });
          toast("Repository untracked.");
          await loadRepos();
        } catch (e) {
          toast(e.message, true);
        }
      });
    };

    renderFilteredCards();
    document.getElementById("gh-repo-filter").oninput = renderFilteredCards;
    document.getElementById("gh-vis-filter").onchange = renderFilteredCards;
  } catch (e) {
    reposEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function showRepoSearch() {
  const reposEl = document.getElementById("gh-repos");
  reposEl.innerHTML = '<div class="panel"><div class="loading">Searching accessible repositories from GitHub…</div></div>';

  try {
    const data = await api("/api/github/search-repos");
    const connected = new Set((state.repos || []).map(r => r.github_id));
    const available = (data.repos || []).filter(r => !connected.has(r.github_id));

    reposEl.innerHTML = `
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <div>
            <h3 style="margin:0;">Import Repositories from GitHub</h3>
            <p class="muted" style="margin:2px 0 0;font-size:12px;">Select repositories from your GitHub account to connect to FlowForge.</p>
          </div>
          <button class="btn secondary" id="gh-back-btn">← Back to Tracked Repos</button>
        </div>

        <div style="margin-bottom:14px;">
          <input id="gh-search-filter" type="search" placeholder="Filter available repositories…" style="width:100%;max-width:360px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel-soft);">
        </div>

        <div id="gh-available-grid" class="repo-grid"></div>
      </div>`;

    document.getElementById("gh-back-btn").onclick = () => renderCurrentView();

    const renderAvailable = (filterText = "") => {
      let list = available;
      if (filterText) {
        list = list.filter(r => r.name.toLowerCase().includes(filterText) || r.full_name.toLowerCase().includes(filterText) || (r.description && r.description.toLowerCase().includes(filterText)));
      }

      const grid = document.getElementById("gh-available-grid");
      if (!list.length) {
        grid.innerHTML = '<div class="empty" style="grid-column: 1 / -1;">No matching repositories available to import.</div>';
        return;
      }

      grid.innerHTML = list.map(r => `
        <div class="repo-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="min-width:0;flex:1;">
              <strong>${esc(r.name)}</strong>
              ${r.private ? '<span class="status-badge status-gray">Private</span>' : '<span class="status-badge status-blue">Public</span>'}
              <br><small class="muted"><a href="${esc(r.html_url)}" target="_blank" rel="noreferrer" style="color:var(--muted);">${esc(r.full_name)} ↗</a></small>
            </div>
            <button class="btn primary" style="font-size:12px;padding:4px 10px;" data-add-repo='${JSON.stringify({ github_id: r.github_id, full_name: r.full_name })}'>
              ＋ Connect
            </button>
          </div>
          <p class="muted" style="margin:8px 0 0;font-size:12px;min-height:30px;">${esc(r.description || "No description")}</p>
          <div style="display:flex;justify-content:space-between;align-items:center;margin-top:8px;font-size:11px;color:var(--muted);">
            <span>${r.language ? `● ${esc(r.language)}` : "Default"} (branch: ${esc(r.default_branch || "main")})</span>
          </div>
        </div>
      `).join("");

      grid.querySelectorAll("[data-add-repo]").forEach(b => b.onclick = async () => {
        b.disabled = true;
        b.textContent = "Connecting…";
        try {
          const info = JSON.parse(b.dataset.addRepo);
          await api("/api/github/repos", { method: "POST", body: JSON.stringify(info) });
          toast(`Connected ${info.full_name}!`);
          await loadRepos();
        } catch (e) {
          b.disabled = false;
          b.textContent = "＋ Connect";
          toast(e.message, true);
        }
      });
    };

    renderAvailable();
    document.getElementById("gh-search-filter").oninput = (e) => renderAvailable(e.target.value.trim().toLowerCase());
  } catch (e) {
    reposEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

async function showRepoDetail(repoId) {
  const reposEl = document.getElementById("gh-repos");
  reposEl.innerHTML = '<div class="panel"><div class="loading">Loading repository details, branches, and commits…</div></div>';

  try {
    const data = await api(`/api/github/repos/${repoId}`);
    const r = data.repo;

    reposEl.innerHTML = `
      <div class="panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
          <button class="btn secondary" id="repo-back">← Back to Repositories</button>
          <div style="display:flex;gap:8px;">
            <a href="${esc(r.html_url)}" target="_blank" rel="noreferrer" class="btn secondary">Open on GitHub ↗</a>
            <button class="btn primary" id="repo-create-pipeline-btn">＋ Create Pipeline for this Repo</button>
          </div>
        </div>

        <div style="margin-bottom:16px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h2 style="margin:0;">${esc(r.full_name)}</h2>
            ${r.private ? '<span class="status-badge status-gray">Private</span>' : '<span class="status-badge status-blue">Public</span>'}
            <span class="status-badge status-gray">Default branch: ${esc(r.default_branch || "main")}</span>
          </div>
          <p class="muted" style="margin:6px 0 0;font-size:14px;">${esc(r.description || "No description provided.")}</p>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:16px;">
          <div>
            <h3 style="margin:0 0 8px;">Branches (${data.branches.length})</h3>
            ${data.branches.length ? data.branches.map(b => `
              <div class="branch-item" style="display:flex;justify-content:space-between;align-items:center;">
                <span><span class="nav-icon">⎇</span> <strong>${esc(b.name)}</strong></span>
                <code style="font-size:11px;">${esc((b.sha || "").slice(0, 7))}</code>
              </div>
            `).join("") : "<p class='muted'>No branches discovered</p>"}
          </div>

          <div>
            <h3 style="margin:0 0 8px;">Pull Requests (${data.pull_requests.length})</h3>
            ${data.pull_requests.length ? data.pull_requests.map(pr => `
              <div class="branch-item">
                <a href="${esc(pr.html_url)}" target="_blank" rel="noreferrer" style="font-weight:600;color:var(--text);text-decoration:none;">
                  #${pr.number} ${esc(pr.title)} ↗
                </a>
                <br><small class="muted">by @${esc(pr.author)} · ${timeAgo(pr.created_at)}</small>
              </div>
            `).join("") : "<p class='muted'>No active pull requests</p>"}
          </div>
        </div>

        <h3 style="margin:20px 0 8px;">Recent Commits (${data.commits.length})</h3>
        ${data.commits.length ? `
          <div class="commit-list">
            ${data.commits.map(c => `
              <div class="commit-item">
                <code>${esc(c.sha.slice(0, 7))}</code>
                <span>${esc(c.message.split("\n")[0])}</span>
                <small class="muted">${c.author ? `by ${esc(c.author)} · ` : ""}${timeAgo(c.date)}</small>
              </div>
            `).join("")}
          </div>
        ` : "<p class='muted'>No commit history available.</p>"}
      </div>`;

    document.getElementById("repo-back").onclick = () => renderCurrentView();
    document.getElementById("repo-create-pipeline-btn").onclick = () => openPipeline(r.id);
  } catch (e) {
    reposEl.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

/* ── Pipelines page ───────────────────────────────────────────────────── */
async function renderPipelinesPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">CI/CD</p><h1>Pipelines<span class="orange">.</span></h1><p class="muted">Build, test, and deploy your code.</p></div>
    <button class="btn primary" id="pl-new">＋ New Pipeline</button></div><div id="pl-list"><div class="loading">Loading pipelines…</div></div>`;
  document.getElementById("pl-new").onclick = openPipeline;
  try {
    const data = await api("/api/pipelines");
    state.pipelines = data.pipelines;
    const list = document.getElementById("pl-list");
    if (!data.pipelines.length) { list.innerHTML = emptyState("No pipelines", "Create your first CI/CD pipeline."); return; }
    list.innerHTML = `<div class="panel board-panel"><table class="task-table"><thead><tr><th>PIPELINE</th><th>REPOSITORY</th><th>BRANCH</th><th>LAST RUN</th><th>STATUS</th><th>DURATION</th><th></th></tr></thead><tbody>
      ${data.pipelines.map(p => `<tr>
        <td><strong style="cursor:pointer;" data-view-pipeline="${p.id}">${esc(p.name)}</strong></td>
        <td><small class="muted">${esc(p.repo_name || "—")}</small></td>
        <td><code>${esc(p.branch)}</code></td>
        <td><small class="muted">${p.last_run_at ? timeAgo(p.last_run_at) : "Never"}</small></td>
        <td>${p.last_status ? statusBadge(p.last_status, p.last_status) : '<span class="muted">—</span>'}</td>
        <td><small>${fmtDuration(p.last_duration)}</small></td>
        <td><div class="row-actions"><button class="btn primary" style="font-size:11px;padding:4px 10px;" data-run-pipeline="${p.id}">▶ Run</button>
          <button class="delete-button" data-delete-pipeline="${p.id}" title="Delete">×</button></div></td>
      </tr>`).join("")}</tbody></table></div>`;
    list.querySelectorAll("[data-view-pipeline]").forEach(b => b.onclick = () => showPipelineDetail(Number(b.dataset.viewPipeline)));
    list.querySelectorAll("[data-run-pipeline]").forEach(b => b.onclick = async () => {
      try { await api(`/api/pipelines/${b.dataset.runPipeline}/run`, { method: "POST" }); toast("Pipeline started!"); renderCurrentView(); } catch (e) { toast(e.message, true); }
    });
    list.querySelectorAll("[data-delete-pipeline]").forEach(b => b.onclick = async () => {
      if (!confirm("Delete this pipeline?")) return;
      try { await api(`/api/pipelines/${b.dataset.deletePipeline}`, { method: "DELETE" }); renderCurrentView(); toast("Pipeline deleted."); } catch (e) { toast(e.message, true); }
    });
  } catch (e) { document.getElementById("pl-list").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

async function showPipelineDetail(pipelineId) {
  const el = $("#page-content");
  el.innerHTML = '<div class="loading">Loading pipeline…</div>';
  try {
    const data = await api(`/api/pipelines/${pipelineId}`);
    const p = data.pipeline;
    el.innerHTML = `<button class="btn secondary" id="pl-back" style="margin-bottom:12px;">← Back to Pipelines</button>
      <div class="panel" style="margin-bottom:16px;"><h2>${esc(p.name)}</h2>
        <p class="muted">Repository: ${esc(p.repo_name || "None")} · Branch: <code>${esc(p.branch)}</code></p>
        <button class="btn primary" id="pl-run-detail" style="margin-top:8px;">▶ Run Pipeline</button></div>
      <h3>Execution History</h3>
      ${data.runs.length ? `<div class="panel board-panel"><table class="task-table"><thead><tr><th>#</th><th>STATUS</th><th>TRIGGER</th><th>COMMIT</th><th>STARTED</th><th>DURATION</th><th></th></tr></thead><tbody>
        ${data.runs.map(r => `<tr><td>${r.id}</td><td>${statusBadge(r.status, r.status)}</td><td>${esc(r.trigger_type)}</td>
          <td><code>${esc(r.commit_sha || "—")}</code></td><td><small class="muted">${timeAgo(r.started_at)}</small></td><td>${fmtDuration(r.duration_ms)}</td>
          <td><div class="row-actions">${r.status === "failed" ? `<button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-retry-run="${r.id}">Retry</button>` : ""}
            ${r.status === "running" ? `<button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-cancel-run="${r.id}">Cancel</button>` : ""}
            <button class="text-button" data-show-stages="${r.id}">Stages</button></div></td></tr>
          <tr class="stage-row hidden" id="stages-${r.id}"><td colspan="7"><div class="stage-flow" id="sf-${r.id}"></div></td></tr>`).join("")}
        </tbody></table></div>` : emptyState("No runs yet", "Click Run Pipeline to start.")}`;
    document.getElementById("pl-back").onclick = () => renderPipelinesPage(el);
    document.getElementById("pl-run-detail").onclick = async () => {
      try { await api(`/api/pipelines/${pipelineId}/run`, { method: "POST" }); toast("Pipeline started!"); showPipelineDetail(pipelineId); } catch (e) { toast(e.message, true); }
    };
    el.querySelectorAll("[data-retry-run]").forEach(b => b.onclick = async () => {
      try { await api(`/api/pipelines/${pipelineId}/runs/${b.dataset.retryRun}/retry`, { method: "POST" }); toast("Retrying…"); showPipelineDetail(pipelineId); } catch (e) { toast(e.message, true); }
    });
    el.querySelectorAll("[data-cancel-run]").forEach(b => b.onclick = async () => {
      try { await api(`/api/pipelines/${pipelineId}/runs/${b.dataset.cancelRun}/cancel`, { method: "POST" }); toast("Cancelled."); showPipelineDetail(pipelineId); } catch (e) { toast(e.message, true); }
    });
    el.querySelectorAll("[data-show-stages]").forEach(b => b.onclick = async () => {
      const row = document.getElementById(`stages-${b.dataset.showStages}`);
      if (!row) return;
      row.classList.toggle("hidden");
      if (!row.classList.contains("hidden")) {
        try {
          const rd = await api(`/api/pipelines/${pipelineId}/runs/${b.dataset.showStages}`);
          const sf = document.getElementById(`sf-${b.dataset.showStages}`);
          sf.innerHTML = rd.stages.map(s => `<div class="stage-block stage-${s.status}">
            <div class="stage-name">${esc(s.name)}</div>
            <div>${statusBadge(s.status, s.status)}</div>
            <small>${fmtDuration(s.duration_ms)}</small>
            ${s.logs ? `<pre class="stage-logs">${esc(s.logs)}</pre>` : ""}
          </div>`).join('<div class="stage-arrow">→</div>');
        } catch {}
      }
    });
  } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ── Deployments page ─────────────────────────────────────────────────── */
async function renderDeploymentsPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">SHIP IT</p><h1>Deployments<span class="orange">.</span></h1><p class="muted">Track and manage your deployments.</p></div>
    <button class="btn primary" id="dep-new">＋ New Deployment</button></div><div id="dep-list"><div class="loading">Loading…</div></div>`;
  document.getElementById("dep-new").onclick = openDeploy;
  try {
    const [dData, eData] = await Promise.all([api("/api/deployments"), api("/api/deployments/environments")]);
    state.deployments = dData.deployments; state.environments = eData.environments;
    const list = document.getElementById("dep-list");
    if (!dData.deployments.length) { list.innerHTML = emptyState("No deployments", "Create your first deployment."); return; }
    list.innerHTML = `<div class="panel board-panel"><table class="task-table"><thead><tr><th>#</th><th>VERSION</th><th>ENVIRONMENT</th><th>PROJECT</th><th>STATUS</th><th>DEPLOYED</th><th>DURATION</th><th></th></tr></thead><tbody>
      ${dData.deployments.map(d => `<tr><td>${d.id}</td><td><code>${esc(d.version)}</code></td>
        <td>${statusBadge(d.environment_slug || "", d.environment_name || "—")}</td>
        <td><small>${esc(d.project_name || d.repo_name || "—")}</small></td>
        <td>${statusBadge(d.status, d.status)}</td>
        <td><small class="muted">${timeAgo(d.started_at)}</small></td><td>${fmtDuration(d.duration_ms)}</td>
        <td><div class="row-actions">${d.status === "success" ? `<button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-rollback="${d.id}">Rollback</button>` : ""}
          ${d.status === "failed" ? `<button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-retry-deploy="${d.id}">Retry</button>` : ""}
        </div></td></tr>`).join("")}</tbody></table></div>`;
    list.querySelectorAll("[data-rollback]").forEach(b => b.onclick = async () => {
      if (!confirm("Rollback this deployment?")) return;
      try { await api(`/api/deployments/${b.dataset.rollback}/rollback`, { method: "POST" }); toast("Rolled back."); renderCurrentView(); } catch (e) { toast(e.message, true); }
    });
    list.querySelectorAll("[data-retry-deploy]").forEach(b => b.onclick = async () => {
      try { await api(`/api/deployments/${b.dataset.retryDeploy}/retry`, { method: "POST" }); toast("Retrying deployment…"); renderCurrentView(); } catch (e) { toast(e.message, true); }
    });
  } catch (e) { document.getElementById("dep-list").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ── Containers page ──────────────────────────────────────────────────── */
let isContainersLoading = false;

async function renderContainersPage(el) {
  if (isContainersLoading) return;

  el.innerHTML = `
    <div class="welcome-row">
      <div>
        <p class="eyebrow">DOCKER ENGINE</p>
        <h1>Containers<span class="orange">.</span></h1>
        <p class="muted">Manage and monitor your Docker containers in real-time.</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn secondary" id="ct-refresh">↻ Refresh</button>
      </div>
    </div>
    <div id="ct-list"><div class="loading">Loading containers…</div></div>`;

  const refreshBtn = document.getElementById("ct-refresh");
  refreshBtn.onclick = () => renderContainersPage(el);

  isContainersLoading = true;
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Loading…";

  try {
    const data = await api("/api/containers");
    isContainersLoading = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "↻ Refresh";

    const list = document.getElementById("ct-list");
    if (!list || state.view !== "containers") return;

    if (!data.available) {
      list.innerHTML = `
        <div class="panel" style="text-align:center;padding:36px;">
          <div style="font-size:32px;margin-bottom:8px;">🐳</div>
          <h3 style="margin:0 0 6px;">Docker Engine Not Connected</h3>
          <p class="muted" style="margin:0 0 16px;max-width:520px;margin-left:auto;margin-right:auto;font-size:13px;line-height:1.5;">
            ${esc(data.message || "Docker daemon is not running or the Docker socket is not accessible.")}
          </p>
          <button class="btn secondary" id="ct-retry-btn">↻ Retry Connection</button>
          <div style="margin-top:20px;padding:12px 16px;background:var(--panel-soft);border:1px solid var(--line);border-radius:8px;max-width:540px;margin-left:auto;margin-right:auto;text-align:left;font-size:12px;line-height:1.6;">
            <strong>Setup & Configuration:</strong><br>
            • <strong>Local Development:</strong> Start Docker Desktop on your machine.<br>
            • <strong>Docker Compose:</strong> If FlowForge is running inside a container, verify that <code>/var/run/docker.sock</code> is mounted in <code>docker-compose.yml</code>.<br>
            • Calls fail instantly (&lt;10ms) without freezing other pages when Docker is stopped.
          </div>
        </div>`;
      document.getElementById("ct-retry-btn").onclick = () => renderContainersPage(el);
      return;
    }

    if (!data.containers || !data.containers.length) {
      list.innerHTML = `
        <div class="panel" style="text-align:center;padding:36px;">
          <h3 style="margin:0 0 6px;">No Containers Found</h3>
          <p class="muted" style="margin:0;">No running or stopped Docker containers were discovered on this engine.</p>
        </div>`;
      return;
    }

    const runningCount = data.containers.filter(c => c.state === "running").length;
    const totalCount = data.containers.length;

    list.innerHTML = `
      <div class="panel board-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;border-bottom:1px solid var(--line);flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <strong>Containers</strong>
            <span class="status-badge status-green">${runningCount} running</span>
            <span class="status-badge status-gray">${totalCount} total</span>
          </div>
        </div>
        <table class="task-table">
          <thead>
            <tr>
              <th>NAME</th>
              <th>IMAGE</th>
              <th>STATUS</th>
              <th>PORTS</th>
              <th>CREATED</th>
              <th>ACTIONS</th>
            </tr>
          </thead>
          <tbody>
            ${data.containers.map(c => `
              <tr>
                <td>
                  <strong>${esc(c.name)}</strong><br>
                  <code style="font-size:10px;">${esc(c.id.slice(0, 12))}</code>
                </td>
                <td><small>${esc(c.image)}</small></td>
                <td>${statusBadge(c.state || "unknown", c.status || c.state || "unknown")}</td>
                <td><small class="muted">${esc(c.ports || "—")}</small></td>
                <td><small class="muted">${timeAgo(c.created)}</small></td>
                <td>
                  <div class="row-actions">
                    ${c.state === "running" ? `
                      <button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-ct-action="${c.id}" data-action="stop">Stop</button>
                      <button class="btn secondary" style="font-size:11px;padding:3px 8px;" data-ct-action="${c.id}" data-action="restart">Restart</button>
                    ` : `
                      <button class="btn primary" style="font-size:11px;padding:3px 8px;" data-ct-action="${c.id}" data-action="start">Start</button>
                    `}
                    <button class="text-button" data-ct-logs="${c.id}">Logs</button>
                  </div>
                </td>
              </tr>
              <tr class="hidden" id="ct-logs-${c.id}">
                <td colspan="6">
                  <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
                    <strong style="font-size:12px;">Container Logs (${esc(c.name)}):</strong>
                    <button class="text-button" data-close-logs="${c.id}">Hide</button>
                  </div>
                  <pre class="stage-logs" style="max-height:220px;overflow:auto;"><div class="loading">Fetching logs…</div></pre>
                </td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>`;

    list.querySelectorAll("[data-ct-action]").forEach(b => b.onclick = async () => {
      const action = b.dataset.action;
      const id = b.dataset.ctAction;
      b.disabled = true;
      b.textContent = `${action}ing…`;
      try {
        await api(`/api/containers/${id}/${action}`, { method: "POST" });
        toast(`Container ${action}ed successfully.`);
        renderContainersPage(el);
      } catch (e) {
        toast(e.message, true);
        b.disabled = false;
        b.textContent = action;
      }
    });

    list.querySelectorAll("[data-ct-logs]").forEach(b => b.onclick = async () => {
      const row = document.getElementById(`ct-logs-${b.dataset.ctLogs}`);
      if (!row) return;
      row.classList.toggle("hidden");
      if (!row.classList.contains("hidden")) {
        try {
          const res = await api(`/api/containers/${b.dataset.ctLogs}/logs?tail=100`);
          row.querySelector("pre").textContent = res.logs || "No logs recorded.";
        } catch (e) {
          row.querySelector("pre").textContent = e.message;
        }
      }
    });

    list.querySelectorAll("[data-close-logs]").forEach(b => b.onclick = () => {
      const row = document.getElementById(`ct-logs-${b.dataset.closeLogs}`);
      if (row) row.classList.add("hidden");
    });
  } catch (e) {
    isContainersLoading = false;
    refreshBtn.disabled = false;
    refreshBtn.textContent = "↻ Refresh";
    const list = document.getElementById("ct-list");
    if (list) list.innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

/* ── Monitoring page ──────────────────────────────────────────────────── */
let monAutoRefreshTimer = null;

async function renderMonitoringPage(el) {
  el.innerHTML = `
    <div class="welcome-row">
      <div>
        <p class="eyebrow">OBSERVABILITY & METRICS</p>
        <h1>Monitoring<span class="orange">.</span></h1>
        <p class="muted">Live Prometheus metrics, Grafana dashboards, and system observability.</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label style="font-size:12px;display:flex;align-items:center;gap:6px;cursor:pointer;margin:0;">
          <input type="checkbox" id="mon-auto-refresh"> Auto-refresh (10s)
        </label>
        <button class="btn secondary" id="mon-refresh">↻ Refresh</button>
        <a id="mon-open-grafana" href="http://localhost:3001" target="_blank" rel="noreferrer" class="btn primary" style="display:inline-flex;align-items:center;gap:6px;">
          <span>📊 Open Grafana Dashboard ↗</span>
        </a>
      </div>
    </div>
    <div id="mon-content"><div class="loading">Collecting metrics & service health…</div></div>`;

  document.getElementById("mon-refresh").onclick = () => renderMonitoringPage(el);

  const autoCheckbox = document.getElementById("mon-auto-refresh");
  if (autoCheckbox) {
    autoCheckbox.onchange = (e) => {
      clearInterval(monAutoRefreshTimer);
      if (e.target.checked) {
        monAutoRefreshTimer = setInterval(() => {
          if (state.view === "monitoring") renderMonitoringPage(el);
          else clearInterval(monAutoRefreshTimer);
        }, 10000);
      }
    };
  }

  try {
    const [sys, checks, grafanaInfo] = await Promise.all([
      api("/api/monitoring/system"),
      api("/api/monitoring/health-checks"),
      api("/api/monitoring/grafana-info").catch(() => ({ url: "http://localhost:3001", available: false })),
    ]);

    const grafanaLink = document.getElementById("mon-open-grafana");
    if (grafanaLink && grafanaInfo.url) {
      grafanaLink.href = grafanaInfo.url;
    }

    const http = sys.http || { totalRequests: 0, errorRatePercent: 0, avgDurationMs: 0, requestsPerSecond: 0, clientErrors: 0, serverErrors: 0, successfulRequests: 0 };
    const c = document.getElementById("mon-content");

    c.innerHTML = `
      <div class="stats-grid">
        ${statCard("CPU Usage", sys.cpu.usage_percent + "%", "◉", sys.cpu.usage_percent > 80 ? "red-bg" : "blue-bg", `${sys.cpu.cores} cores · ${sys.cpu.model.split(" ").slice(0, 3).join(" ")}`)}
        ${statCard("Memory Used", sys.memory.usage_percent + "%", "▤", sys.memory.usage_percent > 85 ? "red-bg" : "blue-bg", `${sys.memory.used_mb}MB / ${sys.memory.total_mb}MB`)}
        ${statCard("HTTP Traffic", http.totalRequests, "⇄", "", `${http.requestsPerSecond}/sec · ${http.successfulRequests} ok`)}
        ${statCard("HTTP Latency", http.avgDurationMs + " ms", "◷", http.avgDurationMs > 500 ? "red-bg" : "green-bg", `Avg response duration`)}
        ${statCard("HTTP Error Rate", http.errorRatePercent + "%", "✕", http.errorRatePercent > 5 ? "red-bg" : "green-bg", `${http.clientErrors + http.serverErrors} errors`)}
        ${statCard("Process Uptime", sys.process.uptime_formatted, "▲", "green-bg", `Node ${sys.node.version} · PID Heap: ${sys.process.heap_used_mb}MB`)}
      </div>

      <div class="content-grid" style="margin-top:16px;">
        <!-- Health Checks Panel -->
        <div class="panel">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 style="margin:0;">Service Health Checks</h3>
            <span class="status-badge status-green">Live probes</span>
          </div>
          ${checks.checks.map(h => `
            <div class="health-check-item">
              <span class="live-dot" style="${h.status === "healthy" ? "" : h.status === "unavailable" ? "background:var(--muted);box-shadow:none;" : "background:var(--danger);box-shadow:0 0 0 4px rgba(239,68,68,.18);"}"></span>
              <div style="flex:1;">
                <div style="display:flex;justify-content:space-between;align-items:center;">
                  <strong>${esc(h.name)}</strong>
                  ${statusBadge(h.status, h.status)}
                </div>
                <small class="muted">${h.details || ""} ${h.response_time_ms ? `· ${h.response_time_ms}ms` : ""}</small>
                ${h.error ? `<br><small style="color:var(--danger);">${esc(h.error)}</small>` : ""}
              </div>
            </div>
          `).join("")}
        </div>

        <!-- Prometheus & Grafana Quick Connect -->
        <div class="panel">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
            <h3 style="margin:0;">Prometheus & Grafana Stack</h3>
            <span class="status-badge status-blue">v${esc(sys.node.version)}</span>
          </div>
          <div style="font-size:13px;line-height:1.6;">
            <div style="padding:10px 12px;background:var(--panel-soft);border:1px solid var(--line);border-radius:8px;margin-bottom:10px;">
              <strong>Scrape Endpoint:</strong> <a href="/api/metrics" target="_blank" style="color:var(--accent);font-family:monospace;">/api/metrics ↗</a><br>
              <small class="muted">Scraped by Prometheus every 15s via <code>prom-client</code>.</small>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px;">
              <a href="http://localhost:9090" target="_blank" rel="noreferrer" class="btn secondary" style="text-align:center;font-size:12px;text-decoration:none;">
                Prometheus UI (9090) ↗
              </a>
              <a href="${esc(grafanaInfo.url)}" target="_blank" rel="noreferrer" class="btn primary" style="text-align:center;font-size:12px;text-decoration:none;">
                Grafana Dashboard (3001) ↗
              </a>
            </div>
            <h4 style="margin:8px 0 4px;font-size:12px;">Sample PromQL Queries:</h4>
            <div style="display:flex;flex-direction:column;gap:6px;">
              <code style="font-size:11px;padding:4px 8px;">rate(http_requests_total[5m])</code>
              <code style="font-size:11px;padding:4px 8px;">histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))</code>
              <code style="font-size:11px;padding:4px 8px;">flowforge_memory_rss_bytes / 1024 / 1024</code>
            </div>
          </div>
        </div>
      </div>

      <div class="panel" style="margin-top:16px;">
        <h3 style="margin:0 0 12px;">Host & Infrastructure Details</h3>
        <div class="info-grid">
          <div><small class="muted">Hostname</small><br><strong>${esc(sys.os.hostname)}</strong></div>
          <div><small class="muted">Platform</small><br><strong>${esc(sys.os.platform)} (${esc(sys.os.arch)})</strong></div>
          <div><small class="muted">OS Release</small><br><strong>${esc(sys.os.type)} ${esc(sys.os.release)}</strong></div>
          <div><small class="muted">Node Runtime</small><br><strong>${esc(sys.node.version)}</strong></div>
          <div><small class="muted">CPU Cores</small><br><strong>${sys.cpu.cores} cores</strong></div>
          <div><small class="muted">Total RAM</small><br><strong>${sys.memory.total_mb} MB</strong></div>
        </div>
      </div>`;
  } catch (e) {
    document.getElementById("mon-content").innerHTML = `<div class="empty">${esc(e.message)}</div>`;
  }
}

/* ── Incidents page ───────────────────────────────────────────────────── */
async function renderIncidentsPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">OPERATIONS</p><h1>Incidents & Alerts<span class="orange">.</span></h1><p class="muted">Track, manage, and resolve incidents.</p></div>
    <button class="btn primary" id="inc-new">＋ Report Incident</button></div>
    <div class="filter-bar"><select id="inc-filter-status"><option value="">All statuses</option><option value="open">Open</option><option value="investigating">Investigating</option><option value="monitoring">Monitoring</option><option value="resolved">Resolved</option></select>
    <select id="inc-filter-severity"><option value="">All severities</option><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></div>
    <div id="inc-list"><div class="loading">Loading incidents…</div></div>`;
  document.getElementById("inc-new").onclick = openIncident;
  const loadIncidents = async () => {
    const status = document.getElementById("inc-filter-status")?.value || "";
    const severity = document.getElementById("inc-filter-severity")?.value || "";
    let url = "/api/incidents?";
    if (status) url += `status=${status}&`;
    if (severity) url += `severity=${severity}&`;
    try {
      const data = await api(url);
      state.incidents = data.incidents;
      const list = document.getElementById("inc-list");
      if (!data.incidents.length) { list.innerHTML = emptyState("No incidents", "No incidents match your filters."); return; }
      list.innerHTML = `<div class="panel board-panel"><table class="task-table"><thead><tr><th>INCIDENT</th><th>SEVERITY</th><th>STATUS</th><th>SOURCE</th><th>CREATED</th><th></th></tr></thead><tbody>
        ${data.incidents.map(i => `<tr>
          <td><strong style="cursor:pointer;" data-view-incident="${i.id}">${esc(i.title)}</strong>${i.project_name ? `<br><small class="muted">${esc(i.project_name)}</small>` : ""}</td>
          <td>${statusBadge(i.severity, severityLabels[i.severity])}</td>
          <td>${statusBadge(i.status, incidentStatusLabels[i.status])}</td>
          <td><small class="muted">${esc(i.source)}</small></td>
          <td><small class="muted">${timeAgo(i.created_at)}</small></td>
          <td><div class="row-actions">
            ${i.status !== "resolved" ? `<select class="small-select" data-update-incident-status="${i.id}">
              ${["open","investigating","monitoring","resolved"].map(s => `<option value="${s}" ${i.status === s ? "selected" : ""}>${incidentStatusLabels[s]}</option>`).join("")}</select>` : ""}
            <button class="delete-button" data-delete-incident="${i.id}" title="Delete">×</button>
          </div></td></tr>`).join("")}</tbody></table></div>`;
      list.querySelectorAll("[data-view-incident]").forEach(b => b.onclick = () => showIncidentDetail(Number(b.dataset.viewIncident)));
      list.querySelectorAll("[data-update-incident-status]").forEach(el => el.onchange = async () => {
        try { await api(`/api/incidents/${el.dataset.updateIncidentStatus}`, { method: "PATCH", body: JSON.stringify({ status: el.value }) }); toast("Status updated."); loadIncidents(); } catch (e) { toast(e.message, true); }
      });
      list.querySelectorAll("[data-delete-incident]").forEach(b => b.onclick = async () => {
        if (!confirm("Delete this incident?")) return;
        try { await api(`/api/incidents/${b.dataset.deleteIncident}`, { method: "DELETE" }); toast("Incident deleted."); loadIncidents(); } catch (e) { toast(e.message, true); }
      });
    } catch (e) { document.getElementById("inc-list").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  loadIncidents();
  document.getElementById("inc-filter-status").onchange = loadIncidents;
  document.getElementById("inc-filter-severity").onchange = loadIncidents;
}

async function showIncidentDetail(incidentId) {
  const el = $("#page-content");
  try {
    const data = await api(`/api/incidents/${incidentId}`);
    const i = data.incident;
    el.innerHTML = `<button class="btn secondary" id="inc-back" style="margin-bottom:12px;">← Back</button>
      <div class="panel" style="margin-bottom:16px;"><div style="display:flex;justify-content:space-between;align-items:start;flex-wrap:wrap;gap:12px;">
        <div><h2>${esc(i.title)}</h2><p class="muted">${esc(i.description || "No description")}</p></div>
        <div>${statusBadge(i.severity, severityLabels[i.severity])} ${statusBadge(i.status, incidentStatusLabels[i.status])}</div></div>
        <div class="info-grid" style="margin-top:12px;">
          <div><small class="muted">Source</small><br>${esc(i.source)}</div>
          <div><small class="muted">Created</small><br>${timeAgo(i.created_at)}</div>
          ${i.resolved_at ? `<div><small class="muted">Resolved</small><br>${timeAgo(i.resolved_at)}</div>` : ""}
          ${i.project_name ? `<div><small class="muted">Project</small><br>${esc(i.project_name)}</div>` : ""}
        </div>
      </div>
      <div class="panel"><h3 style="margin:0 0 12px;">Notes</h3>
        <div id="inc-notes">${data.notes.length ? data.notes.map(n => `<div class="activity-item"><div class="activity-copy">
          <strong>${esc(n.author_name)}</strong> <small class="muted">${timeAgo(n.created_at)}</small>
          <p style="margin:4px 0 0;">${esc(n.content)}</p></div></div>`).join("") : "<p class='muted'>No notes yet.</p>"}</div>
        <div style="display:flex;gap:8px;margin-top:12px;"><input id="inc-note-input" placeholder="Add a note…" style="flex:1;padding:8px 12px;border:1px solid var(--line);border-radius:8px;">
          <button class="btn primary" id="inc-add-note">Add Note</button></div></div>`;
    document.getElementById("inc-back").onclick = () => renderIncidentsPage(el);
    document.getElementById("inc-add-note").onclick = async () => {
      const content = document.getElementById("inc-note-input").value.trim();
      if (!content) return;
      try { await api(`/api/incidents/${incidentId}/notes`, { method: "POST", body: JSON.stringify({ content }) }); toast("Note added."); showIncidentDetail(incidentId); } catch (e) { toast(e.message, true); }
    };
  } catch (e) { el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ── Infrastructure page ──────────────────────────────────────────────── */
async function renderInfraPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">INFRASTRUCTURE</p><h1>Infrastructure<span class="orange">.</span></h1><p class="muted">System resources and services.</p></div></div>
    <div id="infra-content"><div class="loading">Loading infrastructure…</div></div>`;
  try {
    const data = await api("/api/infrastructure");
    const c = document.getElementById("infra-content");
    c.innerHTML = `
      <div class="stats-grid">
        ${statCard("CPUs", data.server.cpus, "⚙", "blue-bg", data.server.cpu_model.split(" ").slice(0, 3).join(" "))}
        ${statCard("Memory", data.server.total_memory_gb + " GB", "▤", "", `${data.server.free_memory_gb} GB free`)}
        ${statCard("Disk", data.server.disk_usage_percent || "N/A", "◉", "", `${data.server.disk_used || "?"} / ${data.server.disk_total || "?"}`)}
        ${statCard("Uptime", data.server.uptime_hours + "h", "◷", "green-bg", data.server.hostname)}
      </div>
      <div class="content-grid">
        <div class="panel"><h3 style="margin:0 0 12px;">Server Details</h3>
          <div class="info-grid">
            <div><small class="muted">Hostname</small><br><strong>${esc(data.server.hostname)}</strong></div>
            <div><small class="muted">OS</small><br><strong>${esc(data.server.os_type)} ${esc(data.server.os_release)}</strong></div>
            <div><small class="muted">Architecture</small><br><strong>${esc(data.server.arch)}</strong></div>
            <div><small class="muted">Platform</small><br><strong>${esc(data.server.platform)}</strong></div>
          </div></div>
        <div class="panel"><h3 style="margin:0 0 12px;">Services</h3>
          ${data.services.map(s => `<div class="health-check-item">
            <span class="live-dot" style="${s.status === "running" || s.status === "connected" ? "" : "background:var(--danger);"}"></span>
            <div><strong>${esc(s.name)}</strong> ${statusBadge(s.status, s.status)}${s.port ? `<br><small class="muted">Port: ${s.port}</small>` : ""}</div>
          </div>`).join("")}</div>
      </div>
      <div class="content-grid">
        <div class="panel"><h3 style="margin:0 0 12px;">Docker</h3>
          ${data.docker.available ? `<div class="info-grid">
            <div><small class="muted">Version</small><br><strong>${esc(data.docker.version)}</strong></div>
            <div><small class="muted">Running</small><br><strong>${data.docker.containers_running} containers</strong></div>
            <div><small class="muted">Total</small><br><strong>${data.docker.containers_total} containers</strong></div>
          </div>` : `<p class="muted">Docker is not available. <a href="https://www.docker.com/products/docker-desktop" target="_blank" rel="noreferrer">Install Docker Desktop</a></p>`}</div>
        <div class="panel"><h3 style="margin:0 0 12px;">Terraform</h3>
          ${data.terraform.available ? `<p><strong>Version:</strong> ${esc(data.terraform.version)}</p>` :
            `<p class="muted">Terraform is not installed. <a href="https://www.terraform.io/downloads" target="_blank" rel="noreferrer">Install Terraform</a></p>`}</div>
      </div>
      <div class="panel"><h3 style="margin:0 0 12px;">Database</h3>
        <div class="info-grid">
          <div><small class="muted">Type</small><br><strong>${esc(data.database.type)}</strong></div>
          <div><small class="muted">Status</small><br>${statusBadge("healthy", data.database.status)}</div>
          <div><small class="muted">Users</small><br><strong>${data.database.users || 0}</strong></div>
          <div><small class="muted">Projects</small><br><strong>${data.database.projects || 0}</strong></div>
          <div><small class="muted">Tasks</small><br><strong>${data.database.tasks || 0}</strong></div>
        </div></div>`;
  } catch (e) { document.getElementById("infra-content").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}

/* ── Analytics page ───────────────────────────────────────────────────── */
async function renderAnalyticsPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">DEVOPS METRICS</p><h1>Analytics<span class="orange">.</span></h1><p class="muted">DORA metrics and DevOps performance.</p></div>
    <select id="ana-days" class="small-select" style="align-self:center;"><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></div>
    <div id="ana-content"><div class="loading">Loading analytics…</div></div>`;
  const loadAnalytics = async () => {
    const days = document.getElementById("ana-days")?.value || 30;
    try {
      const data = await api(`/api/analytics?days=${days}`);
      const c = document.getElementById("ana-content");
      if (data.insufficient_data) {
        c.innerHTML = `<div class="panel" style="text-align:center;padding:40px;"><h3>Insufficient Data</h3><p class="muted">Start running pipelines and deployments to see analytics here.</p></div>`;
        return;
      }
      c.innerHTML = `
        <div class="stats-grid">
          ${statCard("Deployment Frequency", data.deployments.frequency_per_day + "/day", "▲", "blue-bg", `${data.deployments.total} deployments in ${days} days`)}
          ${statCard("Change Failure Rate", data.deployments.change_failure_rate + "%", "✕", data.deployments.change_failure_rate > 15 ? "red-bg" : "green-bg", `${data.deployments.failed} of ${data.deployments.total} failed`)}
          ${statCard("Pipeline Reliability", data.pipelines.reliability + "%", "⟿", data.pipelines.reliability < 80 ? "red-bg" : "green-bg", `${data.pipelines.success} of ${data.pipelines.total} succeeded`)}
          ${statCard("MTTR", data.incidents.mttr_minutes ? data.incidents.mttr_minutes + " min" : "N/A", "◷", "", data.incidents.mttr_minutes ? "Mean time to recovery" : "No resolved incidents")}
        </div>
        <div class="content-grid">
          <div class="panel"><h3 style="margin:0 0 12px;">Pipeline Summary</h3>
            <div class="info-grid">
              <div><small class="muted">Total Runs</small><br><strong>${data.pipelines.total}</strong></div>
              <div><small class="muted">Success</small><br><strong style="color:var(--success);">${data.pipelines.success}</strong></div>
              <div><small class="muted">Failed</small><br><strong style="color:var(--danger);">${data.pipelines.failed}</strong></div>
              <div><small class="muted">Avg Duration</small><br><strong>${fmtDuration(data.pipelines.avg_duration_ms)}</strong></div>
            </div>
            ${renderMiniBar(data.pipelines.success, data.pipelines.failed, data.pipelines.total)}</div>
          <div class="panel"><h3 style="margin:0 0 12px;">Deployment Summary</h3>
            <div class="info-grid">
              <div><small class="muted">Total</small><br><strong>${data.deployments.total}</strong></div>
              <div><small class="muted">Success</small><br><strong style="color:var(--success);">${data.deployments.success}</strong></div>
              <div><small class="muted">Failed</small><br><strong style="color:var(--danger);">${data.deployments.failed}</strong></div>
              <div><small class="muted">Frequency</small><br><strong>${data.deployments.frequency_per_day}/day</strong></div>
            </div>
            ${renderMiniBar(data.deployments.success, data.deployments.failed, data.deployments.total)}</div>
        </div>
        <div class="panel"><h3 style="margin:0 0 12px;">Incident Summary</h3>
          <div class="info-grid">
            <div><small class="muted">Total</small><br><strong>${data.incidents.total}</strong></div>
            <div><small class="muted">Resolved</small><br><strong style="color:var(--success);">${data.incidents.resolved}</strong></div>
            <div><small class="muted">Open</small><br><strong style="color:var(--danger);">${data.incidents.open}</strong></div>
            <div><small class="muted">MTTR</small><br><strong>${data.incidents.mttr_minutes ? data.incidents.mttr_minutes + " min" : "N/A"}</strong></div>
          </div>
        </div>
        <div class="content-grid" style="margin-top:16px;">
          <div class="panel"><h3 style="margin:0 0 12px;">Deployment History</h3>${renderHistoryChart(data.charts.deployment_history, "Deployments")}</div>
          <div class="panel"><h3 style="margin:0 0 12px;">Pipeline History</h3>${renderHistoryChart(data.charts.pipeline_history, "Pipeline runs")}</div>
        </div>`;
    } catch (e) { document.getElementById("ana-content").innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  };
  loadAnalytics();
  document.getElementById("ana-days").onchange = loadAnalytics;
}

function renderHistoryChart(rows, label) {
  if (!rows || !rows.length) return `<p class="muted" style="font-size:12px;">No ${label.toLowerCase()} recorded in this period.</p>`;
  const max = Math.max(...rows.map(r => r.total), 1);
  return `<div class="chart-wrap"><div class="chart-bars">${rows.map(r => {
    const okPct = Math.round(((r.success_count || 0) / max) * 100);
    const failPct = Math.round(((r.failed_count || 0) / max) * 100);
    return `<div class="chart-col" title="${esc(r.day)}: ${r.total} total (${r.success_count || 0} ok, ${r.failed_count || 0} failed)">
      ${failPct > 0 ? `<div class="chart-bar bad" style="height:${Math.max(failPct, 4)}%"></div>` : ""}
      ${okPct > 0 ? `<div class="chart-bar good" style="height:${Math.max(okPct, 4)}%"></div>` : ""}
    </div>`;
  }).join("")}</div><div class="chart-labels"><span>${esc(rows[0].day)}</span><span>${esc(rows[rows.length - 1].day)}</span></div></div>`;
}

function renderMiniBar(success, failed, total) {
  if (!total) return "";
  const sp = (success / total) * 100;
  const fp = (failed / total) * 100;
  return `<div class="mini-bar" style="margin-top:12px;"><div class="mini-bar-fill mini-bar-success" style="width:${sp}%"></div><div class="mini-bar-fill mini-bar-failed" style="width:${fp}%"></div></div>`;
}

/* ── Settings page ────────────────────────────────────────────────────── */
async function renderSettingsPage(el) {
  el.innerHTML = `<div class="welcome-row"><div><p class="eyebrow">CONFIGURATION</p><h1>Settings<span class="orange">.</span></h1><p class="muted">Manage your profile and integrations.</p></div></div>
    <div class="content-grid">
      <div class="panel"><h3 style="margin:0 0 12px;">Profile</h3>
        <label style="display:block;margin-bottom:12px;font-size:13px;font-weight:600;">Name<input id="set-name" value="${esc(state.user.name)}" style="display:block;width:100%;margin-top:4px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;"></label>
        <label style="display:block;margin-bottom:12px;font-size:13px;font-weight:600;">Email<input value="${esc(state.user.email)}" disabled style="display:block;width:100%;margin-top:4px;padding:8px 12px;border:1px solid var(--line);border-radius:8px;background:var(--panel-soft);"></label>
        <button class="btn primary" id="set-save-profile">Save Profile</button></div>
      <div class="panel"><h3 style="margin:0 0 12px;">Integrations</h3>
        <div id="set-github-status" class="health-check-item"><div class="loading">Loading…</div></div>
        <hr style="border:none;border-top:1px solid var(--line);margin:12px 0;">
        <h4 style="margin:0 0 8px;">Environment Variables</h4>
        <p class="muted" style="font-size:12px;margin:0;">Set the following in your <code>.env</code> file:</p>
        <pre class="stage-logs" style="margin-top:8px;">GITHUB_TOKEN=ghp_...\nSESSION_SECRET=your-secret\nPORT=3000</pre></div>
    </div>`;

  document.getElementById("set-save-profile").onclick = async () => {
    try {
      const d = await api("/api/settings/profile", { method: "PATCH", body: JSON.stringify({ name: document.getElementById("set-name").value }) });
      state.user = d.user; $("#user-name").textContent = state.user.name; toast("Profile saved.");
    } catch (e) { toast(e.message, true); }
  };

  try {
    const status = await api("/api/github/status");
    const ghEl = document.getElementById("set-github-status");
    ghEl.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;width:100%;">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="live-dot" style="${status.connected ? "" : "background:var(--muted);box-shadow:none;"}"></span>
          <div>
            <strong>GitHub</strong> ${statusBadge(status.connected ? "healthy" : "unavailable", status.connected ? "Connected" : "Not connected")}
            ${status.connected ? `<br><small class="muted">Connected as @${esc(status.username)}${status.scopes ? ` (${esc(status.scopes)})` : ""}</small>` : ""}
          </div>
        </div>
        <div>
          ${status.connected
            ? `<button class="btn secondary" id="set-gh-disconnect" style="font-size:11px;padding:3px 8px;color:var(--danger);">Disconnect</button>`
            : `<button class="btn primary" id="set-gh-connect" style="font-size:11px;padding:3px 8px;">Connect</button>`}
        </div>
      </div>`;

    if (document.getElementById("set-gh-connect")) {
      document.getElementById("set-gh-connect").onclick = openGitHubModal;
    }
    if (document.getElementById("set-gh-disconnect")) {
      document.getElementById("set-gh-disconnect").onclick = async () => {
        if (!confirm("Disconnect GitHub account?")) return;
        try {
          await api("/api/github/disconnect", { method: "POST" });
          toast("GitHub disconnected.");
          renderSettingsPage(el);
        } catch (e) {
          toast(e.message, true);
        }
      };
    }
  } catch {}
}

/* ── Dialog helpers ───────────────────────────────────────────────────── */
function populateProjects() {
  const s = $("#task-project"), dp = document.getElementById("deploy-project"), ip = document.getElementById("incident-project");
  if (s) {
    const old = s.value;
    s.innerHTML = state.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
    if (state.projects.some(p => String(p.id) === old)) s.value = old;
  }
  if (dp) dp.innerHTML = `<option value="">None</option>` + state.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
  if (ip) ip.innerHTML = `<option value="">None</option>` + state.projects.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("");
}

function openProject() { $("#project-name").value = ""; $("#project-description").value = ""; $("#project-dialog").showModal(); }
function openTask(id = null) {
  if (!state.projects.length) { toast("Create a project first.", true); openProject(); return; }
  state.editingTask = id;
  const t = id ? state.tasks.find(x => x.id === id) : null;
  $("#task-modal-title").textContent = t ? "Edit task" : "Create a task";
  $("#task-title").value = t?.title || ""; $("#task-description").value = t?.description || "";
  $("#task-project").value = String(t?.project_id || state.projects[0].id);
  $("#task-priority").value = t?.priority || "medium"; $("#task-status").value = t?.status || "todo";
  $("#task-due").value = t?.due_date || ""; $("#task-dialog").showModal();
}

async function openPipeline(preselectedRepoId = null) {
  try {
    const rData = await api("/api/github/repos");
    const sel = document.getElementById("pipeline-repo");
    sel.innerHTML = `<option value="">None (standalone)</option>` + (rData.repos || []).map(r => `
      <option value="${r.id}" data-branch="${esc(r.default_branch || "main")}">${esc(r.full_name)}</option>
    `).join("");

    sel.onchange = () => {
      const opt = sel.selectedOptions[0];
      if (opt && opt.dataset.branch) {
        $("#pipeline-branch").value = opt.dataset.branch;
      }
    };

    if (preselectedRepoId) {
      sel.value = String(preselectedRepoId);
      const opt = sel.selectedOptions[0];
      if (opt && opt.dataset.branch) $("#pipeline-branch").value = opt.dataset.branch;
      const repo = (rData.repos || []).find(r => r.id === preselectedRepoId);
      if (repo && !$("#pipeline-name").value) {
        $("#pipeline-name").value = `${repo.name} CI/CD`;
      }
    } else {
      $("#pipeline-name").value = "";
      $("#pipeline-branch").value = "main";
    }
  } catch {
    $("#pipeline-name").value = "";
    $("#pipeline-branch").value = "main";
  }
  $("#pipeline-dialog").showModal();
}

async function openDeploy() {
  try {
    const [eData, rData] = await Promise.all([api("/api/deployments/environments"), api("/api/github/repos").catch(() => ({ repos: [] }))]);
    const envSel = document.getElementById("deploy-env");
    envSel.innerHTML = eData.environments.map(e => `<option value="${e.id}" data-slug="${e.slug}">${esc(e.name)}</option>`).join("");
    const repoSel = document.getElementById("deploy-repo");
    repoSel.innerHTML = `<option value="">None</option>` + rData.repos.map(r => `<option value="${r.id}">${esc(r.full_name)}</option>`).join("");
    populateProjects();
    envSel.onchange = () => {
      const opt = envSel.selectedOptions[0];
      const isProd = opt?.dataset.slug === "production";
      document.getElementById("production-warning").classList.toggle("hidden", !isProd);
    };
    envSel.dispatchEvent(new Event("change"));
  } catch {}
  $("#deploy-dialog").showModal();
}

function openIncident() {
  populateProjects();
  $("#incident-title").value = ""; $("#incident-desc").value = "";
  $("#incident-severity").value = "medium"; $("#incident-dialog").showModal();
}

/* ── Form handlers ────────────────────────────────────────────────────── */
$("#project-form").onsubmit = async e => {
  e.preventDefault();
  try { await api("/api/projects", { method: "POST", body: JSON.stringify({ name: $("#project-name").value, description: $("#project-description").value }) });
    $("#project-dialog").close(); await refreshAll(); toast("Project created."); } catch (err) { toast(err.message, true); }
};

$("#task-form").onsubmit = async e => {
  e.preventDefault();
  const payload = { title: $("#task-title").value, description: $("#task-description").value, projectId: Number($("#task-project").value), priority: $("#task-priority").value, status: $("#task-status").value, dueDate: $("#task-due").value || null };
  try {
    if (state.editingTask) await api(`/api/tasks/${state.editingTask}`, { method: "PATCH", body: JSON.stringify(payload) });
    else await api("/api/tasks", { method: "POST", body: JSON.stringify(payload) });
    $("#task-dialog").close(); await refreshAll(); toast(state.editingTask ? "Task updated." : "Task created.");
  } catch (err) { toast(err.message, true); }
};

$("#pipeline-form").onsubmit = async e => {
  e.preventDefault();
  try {
    await api("/api/pipelines", { method: "POST", body: JSON.stringify({ name: $("#pipeline-name").value, repo_id: $("#pipeline-repo").value || null, branch: $("#pipeline-branch").value || "main" }) });
    $("#pipeline-dialog").close(); renderCurrentView(); toast("Pipeline created.");
  } catch (err) { toast(err.message, true); }
};

$("#deploy-form").onsubmit = async e => {
  e.preventDefault();
  const envSel = document.getElementById("deploy-env");
  const isProd = envSel.selectedOptions[0]?.dataset.slug === "production";
  if (isProd && !document.getElementById("deploy-confirm")?.checked) { toast("Please confirm the production deployment.", true); return; }
  try {
    await api("/api/deployments", { method: "POST", body: JSON.stringify({
      environment_id: Number(envSel.value), version: $("#deploy-version").value,
      project_id: document.getElementById("deploy-project").value || null,
      repo_id: document.getElementById("deploy-repo").value || null,
      commit_sha: $("#deploy-sha").value, confirm_production: isProd
    }) });
    $("#deploy-dialog").close(); renderCurrentView(); toast("Deployment started!");
  } catch (err) {
    if (err.data?.require_confirmation) toast("Please confirm the production deployment.", true);
    else toast(err.message, true);
  }
};

$("#incident-form").onsubmit = async e => {
  e.preventDefault();
  try {
    await api("/api/incidents", { method: "POST", body: JSON.stringify({
      title: $("#incident-title").value, description: $("#incident-desc").value,
      severity: $("#incident-severity").value,
      project_id: document.getElementById("incident-project").value || null,
    }) });
    $("#incident-dialog").close(); renderCurrentView(); toast("Incident created.");
  } catch (err) { toast(err.message, true); }
};

document.querySelectorAll("[data-close]").forEach(b => b.onclick = () => $("#" + b.dataset.close).close());
$("#top-new-task").onclick = () => openTask();

/* ── Init ─────────────────────────────────────────────────────────────── */
async function init() {
  setAuthMode("login");
  try {
    const d = await api("/api/auth/me");
    if (d.user) { state.user = d.user; showApp(); await refreshAll(); }
    else showAuth();
  } catch { showAuth(); }
}
init();
