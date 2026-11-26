# FlowForge API & Platform Architecture Documentation

## 1. System Architecture Overview

FlowForge is designed as a unified full-stack DevOps platform. 

- **Port**: `3000` (Default, configurable via `PORT` environment variable).
- **Backend & Frontend Architecture**: FlowForge runs as a consolidated Single-Page Application (SPA) served directly by Express.
  - **Static Frontend**: Express serves static assets from `./public/` (`index.html`, `app.js`, `styles.css`).
  - **Backend API**: All REST endpoints are mounted under the `/api/` prefix on the same host and port.
  - **No Cross-Origin or Proxy Issues**: Because both the SPA client and the API are served from `http://localhost:3000`, the frontend client uses relative URLs (`/api/...`) with same-origin cookies for sessions. There is no need for a reverse proxy (e.g., Vite dev proxy or Nginx) in local development.
- **Session Management**: Session authentication using `express-session` with HTTP-only cookies (`taskflow.sid`).
- **Database Engine**: Embedded SQLite database via `better-sqlite3` located at `./data/taskflow.sqlite`.

---

## 2. Environment Variables

Create or configure a `.env` file in the root directory:

| Variable | Default Value | Description |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP port the server listens on |
| `NODE_ENV` | `development` | Runtime environment (`development`, `production`, `test`) |
| `SESSION_SECRET` | `local-dev-secret-change-this` | Cryptographic secret used to sign session cookies |
| `COOKIE_SECURE` | `false` | Set to `true` when serving over HTTPS/TLS in production |
| `DATA_DIR` | `./data` | Directory where SQLite database file is stored |
| `GITHUB_TOKEN` | *Optional* | Fallback GitHub Personal Access Token for repo integrations |

---

## 3. Getting Started & Startup Commands

### Prerequisites
- Node.js ≥ 20.0.0
- npm ≥ 10.0.0
- Optional: Docker daemon / Docker Desktop running locally (for live container management)
- Optional: Terraform CLI installed (for infrastructure inspection)

### Installation
```bash
npm install
```

### Starting the Application
```bash
npm start
# or for live reloading during development:
npm run dev
```
Open your browser at: **`http://localhost:3000`**

### Running Automated Tests
```bash
npm test
```

---

## 4. API Endpoints Reference

### Authentication (`/api/auth`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/me` | No | Get the currently authenticated user session |
| `POST` | `/api/auth/register` | No | Register a new user account |
| `POST` | `/api/auth/login` | No | Authenticate user credentials and create session |
| `POST` | `/api/auth/logout` | No | Terminate the active session |

#### Register Payload (`POST /api/auth/register`):
```json
{
  "name": "Alice DevOps",
  "email": "alice@example.com",
  "password": "securepassword123"
}
```
*Response (`201 Created`)*:
```json
{
  "user": {
    "id": 1,
    "name": "Alice DevOps",
    "email": "alice@example.com"
  }
}
```

#### Login Payload (`POST /api/auth/login`):
```json
{
  "email": "alice@example.com",
  "password": "securepassword123"
}
```

---

### System Observability & Health (`/api/*`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | No | Application health status, version, and uptime |
| `GET` | `/api/ready` | No | Readiness probe testing active SQLite connection |
| `GET` | `/api/info` | No | Application metadata, Node version, and hostname |
| `GET` | `/api/metrics` | No | Prometheus-compatible text metrics |
| `GET` | `/api/overview` | Yes | Workspace dashboard metrics, counts, and recent activity |

---

### Projects (`/api/projects`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/projects` | Yes | List all projects belonging to user with progress |
| `GET` | `/api/projects/:id` | Yes | Get single project details and task count |
| `POST` | `/api/projects` | Yes | Create a new project |
| `PATCH` | `/api/projects/:id` | Yes | Update project name or description |
| `PUT` | `/api/projects/:id` | Yes | Idempotent alias for updating project |
| `DELETE`| `/api/projects/:id` | Yes | Delete project and cascade delete tasks |

#### Create Project Payload (`POST /api/projects`):
```json
{
  "name": "Cloud Migration",
  "description": "Migrate core microservices to Kubernetes"
}
```

---

### Tasks (`/api/tasks`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/tasks` | Yes | List tasks with filters (`status`, `priority`, `search`) |
| `GET` | `/api/tasks/:id` | Yes | Get single task details |
| `POST` | `/api/tasks` | Yes | Create a task associated with a project |
| `PATCH` | `/api/tasks/:id` | Yes | Update task status, title, description, priority, or due date |
| `PUT` | `/api/tasks/:id` | Yes | Idempotent alias for updating task |
| `DELETE`| `/api/tasks/:id` | Yes | Delete task |

#### Create Task Payload (`POST /api/tasks`):
```json
{
  "projectId": 1,
  "title": "Set up GitHub Actions workflow",
  "description": "Create deploy.yml for automated staging deployment",
  "priority": "high",
  "status": "todo",
  "dueDate": "2026-12-01"
}
```

---

### GitHub Integration (`/api/github`)

#### Overview & Security
- **Authentication**: Connects via a GitHub Personal Access Token (PAT).
- **Encryption at Rest**: Tokens are encrypted using **AES-256-CBC** with an encryption key derived from `ENCRYPTION_KEY` or `SESSION_SECRET` and stored in SQLite. Tokens are **never** returned in API responses, logged, or stored in frontend browser storage (`localStorage` / `sessionStorage`).
- **Required Scopes**:
  - Classic Token: `repo` (Full control of private repositories) and `read:user` (Read profile data).
  - Fine-grained Token: Repository permissions -> Contents (`Read-only`), Metadata (`Read-only`), Pull requests (`Read-only`).

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/github/status` | Yes | Check connection status, username, scopes, and tracked repo count |
| `POST` | `/api/github/connect` | Yes | Validate token against GitHub, encrypt at rest, and establish connection |
| `POST` | `/api/github/disconnect` | Yes | Disconnect GitHub account and clear stored credentials |
| `GET` | `/api/github/search-repos` | Yes | Query GitHub API for accessible remote repositories (`?q=` filter supported) |
| `GET` | `/api/github/repos` | Yes | List repositories tracked in FlowForge |
| `POST` | `/api/github/repos` | Yes | Import a GitHub repository to track in workspace |
| `GET` | `/api/github/repos/:id` | Yes | View repository metadata, branches, commits, and pull requests |
| `DELETE`| `/api/github/repos/:id` | Yes | Untrack repository |

#### Connect GitHub Payload (`POST /api/github/connect`):
```json
{
  "token": "ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
}
```

*Response (`200 OK`)*:
```json
{
  "connected": true,
  "status": "connected",
  "username": "octocat",
  "avatar_url": "https://avatars.githubusercontent.com/u/583231",
  "scopes": "repo, read:user",
  "repository_access": true
}
```

#### GitHub Status Response (`GET /api/github/status`):
```json
{
  "connected": true,
  "status": "connected",
  "username": "octocat",
  "avatar_url": "https://avatars.githubusercontent.com/u/583231",
  "scopes": "repo, read:user",
  "connected_at": "2026-11-26 18:00:00",
  "repo_count": 3,
  "repository_access": true
}
```

#### Disconnect Response (`POST /api/github/disconnect`):
```json
{
  "connected": false,
  "message": "GitHub account and tracked repositories disconnected successfully."
}
```

---

### CI/CD Pipelines (`/api/pipelines`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/pipelines` | Yes | List pipelines with latest run status |
| `POST` | `/api/pipelines` | Yes | Create a new pipeline |
| `GET` | `/api/pipelines/:id` | Yes | Pipeline details and recent execution history |
| `GET` | `/api/pipelines/:id/runs`| Yes | List runs for a specific pipeline |
| `PATCH` | `/api/pipelines/:id` | Yes | Update pipeline configuration or branch |
| `PUT` | `/api/pipelines/:id` | Yes | Idempotent alias for pipeline update |
| `DELETE`| `/api/pipelines/:id` | Yes | Delete pipeline and execution history |
| `POST` | `/api/pipelines/:id/run`| Yes | Trigger a new execution run across all 5 stages |
| `GET` | `/api/pipelines/runs/:runId` | Yes | Get run execution and stage breakdown |
| `GET` | `/api/pipelines/runs/:runId/logs` | Yes | Fetch complete logs across all stages of a run |
| `GET` | `/api/pipelines/:id/runs/:runId` | Yes | Scoped execution details for specific pipeline |
| `POST` | `/api/pipelines/:id/runs/:runId/retry` | Yes | Re-run a failed pipeline execution |
| `POST` | `/api/pipelines/:id/runs/:runId/cancel`| Yes | Cancel a running/pending execution |

#### Create Pipeline Payload (`POST /api/pipelines`):
```json
{
  "name": "Main CI/CD Pipeline",
  "branch": "main",
  "repo_id": 1
}
```

#### Pipeline Stages Workflow:
1. **Source**: Clones and verifies commit branch and repository.
2. **Build**: Runs dependency check and build scripts.
3. **Test**: Executes unit and integration test runner.
4. **Docker Image**: Builds and tags container images.
5. **Deployment**: Deploys artifact to target environment.

---

### Deployments (`/api/deployments`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/deployments/environments` | Yes | List user environments (`development`, `staging`, `production`) |
| `GET` | `/api/deployments` | Yes | List deployment history with environment & status |
| `GET` | `/api/deployments/:id` | Yes | Get specific deployment details |
| `POST` | `/api/deployments` | Yes | Trigger a deployment to a target environment |
| `POST` | `/api/deployments/:id/retry` | Yes | Retry a failed deployment |
| `POST` | `/api/deployments/:id/rollback` | Yes | Roll back an environment to a previous version |

#### Deploy Payload (`POST /api/deployments`):
```json
{
  "environment_id": 1,
  "version": "1.0.4",
  "project_id": 1,
  "repo_id": 1,
  "commit_sha": "a1b2c3d4",
  "confirm_production": false
}
```
*Note*: Deployments to `production` require explicit confirmation (`confirm_production: true`), returning `400 Bad Request` with `{ require_confirmation: true }` if missing.

---

### Containers (`/api/containers`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/containers/status`| Yes | Check if Docker daemon is accessible |
| `GET` | `/api/containers` | Yes | List running/stopped local containers |
| `POST` | `/api/containers/:id/:action` | Yes | Container lifecycle actions (`start`, `stop`, `restart`) |
| `GET` | `/api/containers/:id/logs` | Yes | Fetch standard output / error logs for container |
| `GET` | `/api/containers/:id/inspect` | Yes | Inspect container inspect JSON metadata |

---

### Monitoring & Infrastructure (`/api/monitoring`, `/api/infrastructure`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/monitoring/system` | Yes | Real-time CPU, RAM, Disk, and live HTTP stats (RPS, latency, errors) |
| `GET` | `/api/monitoring/health-checks`| Yes | Automated status checks for DB, Server, Docker, Prometheus, and Grafana |
| `GET` | `/api/monitoring/history` | Yes | Historical snapshots of system metrics |
| `GET` | `/api/monitoring/grafana-info` | Yes | Configured Grafana dashboard URL and availability status |
| `POST` | `/api/monitoring/alerts/webhook` | No | Prometheus Alertmanager webhook: creates and resolves incidents automatically |
| `GET` | `/api/infrastructure` | Yes | Detailed host machine hardware, OS, and tool availability |

#### Alertmanager Webhook Payload (`POST /api/monitoring/alerts/webhook`):
```json
{
  "receiver": "flowforge-webhook",
  "status": "firing",
  "alerts": [
    {
      "status": "firing",
      "labels": {
        "alertname": "HighHttpErrorRate",
        "severity": "high"
      },
      "annotations": {
        "summary": "High HTTP 5xx error rate",
        "description": "HTTP 5xx error rate exceeded 5% for 2 minutes."
      },
      "startsAt": "2026-11-26T22:00:00Z"
    }
  ]
}
```

---

### Incidents & Alerts (`/api/incidents`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/incidents` | Yes | List incidents with status and severity filters |
| `POST` | `/api/incidents` | Yes | Create an incident manually or via automated trigger |
| `GET` | `/api/incidents/:id` | Yes | View incident details and chronological timeline notes |
| `PATCH` | `/api/incidents/:id` | Yes | Update status (`open`, `investigating`, `resolved`) or severity |
| `DELETE`| `/api/incidents/:id` | Yes | Remove incident record |
| `POST` | `/api/incidents/:id/notes` | Yes | Append investigation notes / updates to incident |

---

### Analytics & DORA Metrics (`/api/analytics`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/analytics?days=30` | Yes | Computes Deployment Frequency, Change Failure Rate, Pipeline Reliability, and MTTR (Mean Time to Recovery) with timeline charts |

---

### Settings & User Profile (`/api/settings`)

| Method | Endpoint | Auth Required | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/settings` | Yes | Get integration settings and user profile details |
| `PATCH` | `/api/settings/profile` | Yes | Update display name |
| `PUT` | `/api/settings/:key` | Yes | Store generic integration key/value configuration |
| `DELETE`| `/api/settings/:key` | Yes | Remove integration key/value configuration |
| `GET` | `/api/settings/activity` | Yes | Audit log of all recent system activities |

---

## 5. Known Limitations & External Integrations

1. **Docker CLI / Daemon**:
   - The containers module calls the local `docker` binary using secure `execFileSync`.
   - If Docker Desktop or the Docker daemon is not running on the host, the UI gracefully reports Docker as unavailable with installation guidance rather than crashing.
2. **Terraform**:
   - Infrastructure detection inspects the host path for `terraform`. If absent, the platform informs the user and continues operating normally.
3. **GitHub API Rate Limits**:
   - Unauthenticated GitHub calls are subject to GitHub's strict IP rate limits (60/hr).
   - Connecting a GitHub Personal Access Token (PAT) in **Settings** or **Repositories** raises rate limits to 5,000/hr and unlocks private repository discovery.
4. **Sandboxed Test Execution**:
   - Network socket binding (`localhost:3000`) requires permission outside standard unprivileged sandboxes. Automated test runs succeed with unconstrained local loopback privileges.
