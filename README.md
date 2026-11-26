# FlowForge — Unified DevOps Platform

FlowForge is a full-stack DevOps management platform combining project and task tracking, GitHub repository management, 5-stage CI/CD pipelines, multi-environment deployments with production safeguards & rollbacks, Docker container management, live system monitoring, incident management, and DORA analytics.

## Key Features

### Workspace
- **Overview Dashboard**: Unified metrics, active pipeline counts, deployment status, and real-time activity log.
- **Projects**: Portfolio management with automatic task progress calculation.
- **Tasks**: Priority management, due dates, statuses (`todo`, `in_progress`, `done`), filtering, and search.

### DevOps
- **GitHub Integration**: Connect GitHub personal access tokens, explore repositories, view branches, and inspect recent commits.
- **CI/CD Pipelines**: Automated 5-stage workflows (`source` → `build` → `test` → `docker` → `deploy`) with live status logs, cancel, and retry.
- **Deployments**: Track multi-environment deployments (`development`, `staging`, `production`) with built-in production safety confirmations and instant rollbacks.
- **Containers**: Real-time Docker container status, container lifecycle operations (`start`, `stop`, `restart`), and live container log streaming.
- **Infrastructure**: Hardware monitoring (CPU, RAM, Disk, Uptime) and host service discovery (Node.js, Docker, Terraform, SQLite).

### Operations
- **Monitoring**: Live health checks across all system layers and background snapshotting.
- **Incidents & Alerts**: Report incidents with severity levels, add investigation notes, and track resolution timelines.
- **Analytics**: DORA metrics including Deployment Frequency, Change Failure Rate, Pipeline Reliability, and MTTR (Mean Time to Recovery).

### System
- **Settings**: Profile configuration, GitHub connection status, and complete audit activity logging.
- **API Documentation**: Detailed endpoint documentation available in [API.md](file:///Users/bhavesh/sem_5_projects/devops_project/API.md).

## GitHub Integration Setup

FlowForge connects directly to GitHub using a Personal Access Token (PAT) to enable repository synchronization, branch and commit discovery, and pipeline integration.

### 1. Generating a Token on GitHub
1. Navigate to **GitHub → Settings → Developer Settings → Personal Access Tokens** (or use [github.com/settings/tokens/new](https://github.com/settings/tokens/new)).
2. Select scopes:
   - **`repo`** (Full control of private repositories)
   - **`read:user`** (Read user profile data)
3. Set an appropriate expiration date and generate the token.

### 2. Connecting in FlowForge
1. Open FlowForge and click **Repositories** in the sidebar.
2. Click **Connect GitHub**.
3. In the modal, paste your Personal Access Token and click **Verify & Connect**.
4. FlowForge verifies the token against GitHub's official API (`/user` and `/user/repos`), verifies repository access, and securely encrypts the token at rest.

### 3. Security Highlights
- **AES-256 Encryption**: Tokens are encrypted at rest on the server using AES-256 with a key derived from `SESSION_SECRET` or `ENCRYPTION_KEY`.
- **Zero Frontend Storage**: Tokens are **never** stored in browser `localStorage`, `sessionStorage`, or cookies.
- **No Response Leakage**: Token strings are excluded from all API responses and logs.
- **Immediate Disconnect**: Clicking **Disconnect** purges the encrypted credentials from the database and stops any further API calls.

### 4. Linking Repositories to Pipelines
1. In the **Repositories** page, click **＋ Add / Sync Repository** to import repositories from your GitHub account into FlowForge.
2. Click **＋ Pipeline** on any repository card (or open **Pipelines → ＋ New Pipeline**).
3. The pipeline modal automatically selects the repository and defaults to its primary branch (e.g. `main`).
4. Running the pipeline executes the 5-stage workflow referencing the selected repository.

## Technology Stack

| Area | Technologies |
|---|---|
| Application | Node.js, Express, HTML, CSS, JavaScript |
| Database | SQLite |
| Containerization | Docker, Docker Compose |
| CI/CD | Jenkins, GitHub |
| Monitoring | Prometheus, Grafana |
| Testing | npm test and project test suite |

## Architecture

```text
Developer
   |
   v
GitHub Repository
   |
   | Push / Webhook
   v
Jenkins Pipeline
   |
   +--> Checkout source code
   +--> Install dependencies
   +--> Run automated tests
   +--> Prepare rollback state
   +--> Build versioned Docker image
   +--> Deploy application
   +--> Check application health
   |
   +--> Roll back if deployment fails
   |
   v
FlowForge Application
   |
   +--> Health and metrics endpoints
   |
   v
Prometheus ------> Grafana Dashboard
## Prerequisites
- Git, Node.js, npm, Docker Desktop, and Jenkins are required.

## Run Locally

Install dependencies and configure the local environment:

```bash
npm ci
cp .env.example .env
```

Configure the required environment variables in `.env`, including a strong, unique `SESSION_SECRET`. Start the application with:

```bash
npm start
```

Open http://localhost:3000.

## Prometheus & Grafana Observability Integration

FlowForge features a fully automated Prometheus & Grafana observability stack with auto-provisioned dashboards and alert rules.

### 1. Architecture Overview
```text
FlowForge Application (port 3000)
       │
       ├─► /api/metrics (Prometheus scrape endpoint, prom-client)
       │         ▲
       │         │ (scrapes every 15s)
       │   Prometheus (port 9090)
       │         │
       │         ├─► Alert Rules (FlowForgeServiceDown, HighErrorRate, HighLatency)
       │         ▼
       │   Grafana (port 3001)
       │         └─► Auto-provisioned "FlowForge DevOps Platform" Dashboard
       │
       └─◄ POST /api/monitoring/alerts/webhook (Alertmanager auto-incident creation)
```

### 2. Metrics Collected

#### HTTP Traffic & Latency
- `http_requests_total{method, route, status_code}`: Request counter with normalized routes to prevent cardinality explosion (e.g. `/api/projects/:id`).
- `http_request_duration_seconds{method, route, status_code}`: Request duration histogram (p50, p95, p99).
- `http_requests_in_flight{method}`: Real-time gauge of active concurrent requests.

#### System & Node.js Runtime
- `flowforge_uptime_seconds`: Application uptime.
- `flowforge_memory_rss_bytes`: Process resident memory.
- `flowforge_process_cpu_user_seconds_total`: Process CPU usage.
- `flowforge_nodejs_heap_size_used_bytes`: V8 heap allocation.

#### FlowForge DevOps Business Metrics
- `flowforge_projects_total`: Total active projects.
- `flowforge_tasks_total`: Total tasks tracked.
- `flowforge_pipelines_total`: Pipelines configured.
- `flowforge_pipeline_runs_total{status}`: Pipeline execution history.
- `flowforge_deployments_total{status}`: Deployments by environment.
- `flowforge_incidents_total{status, severity}`: Incident status tracking.

### 3. Starting the Monitoring Stack with Docker Compose

Configure your `.env` file (or use defaults):
```bash
GRAFANA_ADMIN_PASSWORD=admin
```

Start all services:
```bash
docker compose up -d
```

Check running containers:
```bash
docker compose ps
```

| Service | Host Port | Internal Port | Description |
| :--- | :--- | :--- | :--- |
| **FlowForge App** | `http://localhost:3000` | `3000` | Application UI & API |
| **Prometheus** | `http://localhost:9090` | `9090` | Metrics scraper & PromQL console |
| **Grafana** | `http://localhost:3001` | `3000` | Monitoring dashboards (`admin` / `admin`) |

View logs:
```bash
docker compose logs -f prometheus
docker compose logs -f grafana
```

Stop services:
```bash
docker compose down
```

### 4. Automated Alert Rules & Incident Integration
Alert rules are defined in `monitoring/prometheus/alert.rules.yml`:
- **FlowForgeServiceDown**: Triggered if target is unreachable (`up == 0`) for > 1 minute.
- **HighHttpErrorRate**: Triggered if 5xx errors exceed 5% over 2 minutes.
- **HighHttpLatency**: Triggered if 95th percentile latency exceeds 1.0s over 5 minutes.
- **HighMemoryUsage**: Triggered if memory RSS exceeds 500MB for > 5 minutes.

Alerts delivered to `POST /api/monitoring/alerts/webhook` automatically open incidents in FlowForge's Incident Management view, track notes, and auto-resolve when the condition clears.

## Docker & Container Management Architecture

FlowForge provides real-time container management with non-blocking asynchronous I/O:
- **Direct Engine API via Unix Domain Socket**: Queries Docker Engine via `/var/run/docker.sock` over HTTP with zero external CLI dependencies.
- **Fail-Fast Availability**: Caches Docker Engine availability status with an 8-second TTL. If Docker is offline or unmounted, requests return immediately without blocking Express.
- **Authentication Safeguard**: All container endpoints strictly enforce session authentication prior to any Docker socket query.
- **Security & Permissions**:
  - In Docker Compose, the host Docker socket (`/var/run/docker.sock`) is by default commented out for security.
  - For local development container management inside Docker Compose, mount the socket as read-only (`:ro`) in `docker-compose.yml`:
    ```yaml
    volumes:
      - taskflow_data:/app/data
      - /var/run/docker.sock:/var/run/docker.sock:ro
    ```
  - Note: In shared or production environments, avoid mounting the Docker socket to minimize root escalation risks.

## Run with Docker Compose
Configure the required variables in `.env`, including `GRAFANA_ADMIN_PASSWORD`.
```bash
docker compose up --build -d
docker compose ps
```

| Service | URL |
|---|---|
| FlowForge | http://localhost:3000 |
| Prometheus | http://localhost:9090 |
| Grafana | http://localhost:3001 |

Stop the services with `docker compose down`. Avoid `docker compose down -v` unless you intend to delete the persistent volumes and their data.

## Jenkins CI/CD Pipeline

The Jenkins pipeline is defined in the `Jenkinsfile` and runs automated build and deployment steps.

1. Configure a Jenkins Pipeline job using Pipeline script from SCM.
2. Select Git and enter the GitHub repository URL.
3. Set the branch to `main` and script path to `Jenkinsfile`.
4. Ensure the Jenkins agent has Git, Node.js/npm, and Docker access.
5. Add a Jenkins Secret text credential with ID `grafana-admin-password`.
6. Configure the GitHub webhook and the corresponding Jenkins trigger.
7. Run a build and review the Jenkins console output.

### Pipeline stages

- Checkout source code
- Install dependencies and run automated tests
- Prepare rollback state
- Build a versioned Docker image
- Deploy the application and verify its health
- Attempt rollback if deployment verification fails

The `grafana-admin-password` credential must match the Grafana administrator password used by the deployment. Never commit passwords, credentials, or the local `.env` file.

## Rollback Strategy

The pipeline retains a previously working application image so it can attempt to restore the earlier version when a deployment fails. Rollback depends on the previous image and persistent application data remaining available. Database schema changes may require separate migration and recovery procedures.

## API and Health Checks

Check the application health, readiness, information, and metrics endpoints:

```bash
curl http://localhost:3000/api/health
curl http://localhost:3000/api/ready
curl http://localhost:3000/api/info
curl http://localhost:3000/api/metrics
```

Open Prometheus at http://localhost:9090 and check **Status → Targets** to verify the FlowForge scrape target. Open Grafana at http://localhost:3001 to view the monitoring dashboard.

## Troubleshooting

### Application is unavailable
```bash
docker compose ps
docker compose logs --tail=100 taskflow
curl http://localhost:3000/api/health
```

### Prometheus target is down
- Confirm that the application container is running.
- Verify that the metrics endpoint is reachable from the Compose network.
- Inspect **Status → Targets** in Prometheus.

### Grafana fails to start
- Confirm that `GRAFANA_ADMIN_PASSWORD` is configured.
- For Jenkins deployments, verify that the `grafana-admin-password` credential exists.
```bash
docker compose logs --tail=100 grafana
```

### Jenkins build fails
Review the failed pipeline stage and console output. Check repository settings, credentials, environment variables, dependencies, and Docker daemon access.

## Security and Limitations

This is a learning project, not a production-hardened service. Before real-world deployment, review HTTPS, session storage, CSRF protection, rate limiting, access control, database backups, secret management, and infrastructure hardening.

Never commit `.env` files, credentials, or database files.

## Demo Flow

1. Register and sign in to FlowForge.
2. Create a project and add tasks.
3. Update task statuses and demonstrate dashboard progress.
4. Show the health and metrics endpoints.
5. Push a change to GitHub and demonstrate the Jenkins webhook.
6. Show automated tests and pipeline stages.
7. Demonstrate rollback in a controlled test environment.
8. Show Prometheus targets and the Grafana dashboard.

---

**Project:** FlowForge DevOps Capstone
<<<<<<< HEAD
**Repository:** https://github.com/bhavesh/flowforge-devops-capstone
=======
**Repository:** https://github.com/bhaveshkumbhalwar/flowforge-devops-capstone
>>>>>>> 44f1e58 (update the ui and added new features)

## Repository Structure

```text
Jenkinsfile
Dockerfile
docker-compose.yml
monitoring/prometheus.yml
server.js
public/
src/
test/
```
