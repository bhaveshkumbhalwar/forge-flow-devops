const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const dataDir = process.env.DATA_DIR || path.join(__dirname, "..", "data");
fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, "taskflow.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// ── Existing tables (preserved) ──────────────────────────────────────────
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS tasks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'todo'    CHECK(status IN ('todo','in_progress','done')),
  priority    TEXT    NOT NULL DEFAULT 'medium'  CHECK(priority IN ('low','medium','high')),
  due_date    TEXT,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_projects_user_id ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project_id ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status     ON tasks(status);
`);

// ── DevOps tables ────────────────────────────────────────────────────────

// GitHub integration settings
db.exec(`
CREATE TABLE IF NOT EXISTS github_connections (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_enc   TEXT    NOT NULL,
  username    TEXT    NOT NULL DEFAULT '',
  avatar_url  TEXT    NOT NULL DEFAULT '',
  scopes      TEXT    NOT NULL DEFAULT '',
  connected_at TEXT   NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id)
);
`);

try {
  db.exec("ALTER TABLE github_connections ADD COLUMN scopes TEXT NOT NULL DEFAULT ''");
} catch {}

// GitHub repositories
db.exec(`
CREATE TABLE IF NOT EXISTS repositories (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  github_id     INTEGER NOT NULL,
  full_name     TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  description   TEXT    NOT NULL DEFAULT '',
  html_url      TEXT    NOT NULL DEFAULT '',
  default_branch TEXT   NOT NULL DEFAULT 'main',
  private       INTEGER NOT NULL DEFAULT 0,
  language      TEXT    NOT NULL DEFAULT '',
  connected_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, github_id)
);
CREATE INDEX IF NOT EXISTS idx_repos_user ON repositories(user_id);
`);

// CI/CD pipelines
db.exec(`
CREATE TABLE IF NOT EXISTS pipelines (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT    NOT NULL,
  repo_id       INTEGER REFERENCES repositories(id) ON DELETE SET NULL,
  branch        TEXT    NOT NULL DEFAULT 'main',
  config        TEXT    NOT NULL DEFAULT '{}',
  created_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pipelines_user ON pipelines(user_id);
`);

// Pipeline runs
db.exec(`
CREATE TABLE IF NOT EXISTS pipeline_runs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  pipeline_id   INTEGER NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  status        TEXT    NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','failed','cancelled')),
  trigger_type  TEXT    NOT NULL DEFAULT 'manual',
  commit_sha    TEXT    NOT NULL DEFAULT '',
  commit_msg    TEXT    NOT NULL DEFAULT '',
  started_at    TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at   TEXT,
  duration_ms   INTEGER,
  logs          TEXT    NOT NULL DEFAULT '',
  error_msg     TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_pipeline ON pipeline_runs(pipeline_id);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_status   ON pipeline_runs(status);
`);

// Pipeline stages
db.exec(`
CREATE TABLE IF NOT EXISTS pipeline_stages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id      INTEGER NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  stage_order INTEGER NOT NULL DEFAULT 0,
  status      TEXT    NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','failed','skipped')),
  started_at  TEXT,
  finished_at TEXT,
  duration_ms INTEGER,
  logs        TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_stages_run ON pipeline_stages(run_id);
`);

// Environments
db.exec(`
CREATE TABLE IF NOT EXISTS environments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name        TEXT    NOT NULL,
  slug        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, slug)
);
`);

// Seed default environments per user (done lazily in route)

// Deployments
db.exec(`
CREATE TABLE IF NOT EXISTS deployments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id      INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  repo_id         INTEGER REFERENCES repositories(id) ON DELETE SET NULL,
  environment_id  INTEGER REFERENCES environments(id) ON DELETE SET NULL,
  pipeline_run_id INTEGER REFERENCES pipeline_runs(id) ON DELETE SET NULL,
  version         TEXT    NOT NULL DEFAULT '0.0.1',
  commit_sha      TEXT    NOT NULL DEFAULT '',
  status          TEXT    NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','failed','rolled_back')),
  triggered_by    TEXT    NOT NULL DEFAULT 'manual',
  logs            TEXT    NOT NULL DEFAULT '',
  started_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at     TEXT,
  duration_ms     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deployments_user   ON deployments(user_id);
CREATE INDEX IF NOT EXISTS idx_deployments_status ON deployments(status);
`);

// Incidents
db.exec(`
CREATE TABLE IF NOT EXISTS incidents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title           TEXT    NOT NULL,
  description     TEXT    NOT NULL DEFAULT '',
  severity        TEXT    NOT NULL DEFAULT 'medium' CHECK(severity IN ('critical','high','medium','low')),
  status          TEXT    NOT NULL DEFAULT 'open' CHECK(status IN ('open','investigating','monitoring','resolved')),
  source          TEXT    NOT NULL DEFAULT 'manual',
  project_id      INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  deployment_id   INTEGER REFERENCES deployments(id) ON DELETE SET NULL,
  pipeline_run_id INTEGER REFERENCES pipeline_runs(id) ON DELETE SET NULL,
  created_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at     TEXT,
  updated_at      TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_incidents_user   ON incidents(user_id);
CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
`);

// Incident notes
db.exec(`
CREATE TABLE IF NOT EXISTS incident_notes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  incident_id INTEGER NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content     TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_incident_notes_incident ON incident_notes(incident_id);
`);

// Activity log
db.exec(`
CREATE TABLE IF NOT EXISTS activity_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT    NOT NULL,
  title       TEXT    NOT NULL,
  detail      TEXT    NOT NULL DEFAULT '',
  entity_type TEXT    NOT NULL DEFAULT '',
  entity_id   INTEGER,
  created_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_activity_user ON activity_log(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_time ON activity_log(created_at);
`);

// Integration settings
db.exec(`
CREATE TABLE IF NOT EXISTS integration_settings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key         TEXT    NOT NULL,
  value       TEXT    NOT NULL DEFAULT '',
  updated_at  TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(user_id, key)
);
`);

// Monitoring records (for storing periodic snapshots)
db.exec(`
CREATE TABLE IF NOT EXISTS monitoring_snapshots (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cpu_percent     REAL,
  memory_percent  REAL,
  memory_used_mb  REAL,
  memory_total_mb REAL,
  disk_percent    REAL,
  disk_used_gb    REAL,
  disk_total_gb   REAL,
  uptime_seconds  REAL,
  heap_used_mb    REAL,
  heap_total_mb   REAL,
  response_time_ms REAL,
  recorded_at     TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_monitoring_time ON monitoring_snapshots(recorded_at);
`);

module.exports = db;
