const http = require("http");
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");

const execFileAsync = promisify(execFile);

// Configurable Docker socket path. Default to standard Unix domain socket.
const DOCKER_SOCKET_PATH = process.env.DOCKER_SOCKET_PATH || "/var/run/docker.sock";

// In-memory cache for Docker engine availability (TTL: 8 seconds)
let availabilityCache = {
  checkedAt: 0,
  available: false,
  method: null, // "socket" | "cli" | null
  info: null,
};

function hasSocketFile() {
  try {
    return fs.existsSync(DOCKER_SOCKET_PATH);
  } catch {
    return false;
  }
}

// ── Low-Level HTTP over Unix Domain Socket ──────────────────────────────────
function dockerSocketRequest(path, method = "GET", postData = null, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const options = {
      socketPath: DOCKER_SOCKET_PATH,
      path,
      method,
      timeout: timeoutMs,
      headers: postData
        ? {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(postData),
          }
        : {},
    };

    const req = http.request(options, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => {
        try {
          if (res.statusCode >= 400) {
            const err = new Error(data || `Docker Engine API returned status ${res.statusCode}`);
            err.statusCode = res.statusCode;
            return reject(err);
          }
          if (res.statusCode === 204 || !data) return resolve(null);
          resolve(JSON.parse(data));
        } catch {
          resolve(data);
        }
      });
    });

    req.on("timeout", () => {
      req.destroy();
      const err = new Error(`Docker socket request timed out (${timeoutMs}ms)`);
      err.code = "ETIMEDOUT";
      reject(err);
    });

    req.on("error", (err) => {
      reject(err);
    });

    if (postData) req.write(postData);
    req.end();
  });
}

// ── Check Docker Engine Availability (Fast & Cached) ────────────────────────
async function checkDockerAvailable(forceFresh = false) {
  const now = Date.now();
  if (!forceFresh && now - availabilityCache.checkedAt < 8000) {
    return {
      available: availabilityCache.available,
      method: availabilityCache.method,
      info: availabilityCache.info,
    };
  }

  // 1. Try Docker Unix Domain Socket if present
  if (hasSocketFile()) {
    try {
      const ping = await dockerSocketRequest("/_ping", "GET", null, 1500);
      if (ping === "OK" || ping === true) {
        let versionInfo = null;
        try {
          versionInfo = await dockerSocketRequest("/version", "GET", null, 1500);
        } catch {}

        availabilityCache = {
          checkedAt: now,
          available: true,
          method: "socket",
          info: versionInfo ? `Docker Engine v${versionInfo.Version || "latest"}` : "Docker Socket Connected",
        };
        return availabilityCache;
      }
    } catch {
      // Socket ping failed; fallback to CLI check
    }
  }

  // 2. Try CLI binary with strict 1500ms timeout
  try {
    const { stdout } = await execFileAsync("docker", ["--version"], { timeout: 1500 });
    const versionStr = stdout.trim();
    availabilityCache = {
      checkedAt: now,
      available: true,
      method: "cli",
      info: versionStr,
    };
    return availabilityCache;
  } catch {
    // Neither socket nor CLI is available
  }

  availabilityCache = {
    checkedAt: now,
    available: false,
    method: null,
    info: "Docker is not available. Start Docker Desktop or verify /var/run/docker.sock mount.",
  };
  return availabilityCache;
}

// Helper to format ports from Docker API format to string
function formatPorts(ports) {
  if (!ports || !Array.isArray(ports)) return "—";
  return ports
    .map((p) => {
      if (p.PublicPort) {
        return `${p.PublicPort}:${p.PrivatePort}/${p.Type || "tcp"}`;
      }
      return `${p.PrivatePort}/${p.Type || "tcp"}`;
    })
    .join(", ") || "—";
}

// ── List Containers (Async) ─────────────────────────────────────────────────
async function listContainers(all = true) {
  const status = await checkDockerAvailable();
  if (!status.available) {
    return { available: false, containers: [], message: status.info };
  }

  // Method A: Docker Socket (Preferred & Fast)
  if (status.method === "socket") {
    try {
      const raw = await dockerSocketRequest(`/v1.41/containers/json?all=${all ? 1 : 0}`, "GET", null, 2500);
      const list = Array.isArray(raw)
        ? raw.map((c) => ({
            id: c.Id,
            name: (c.Names && c.Names[0]) ? c.Names[0].replace(/^\//, "") : c.Id.slice(0, 12),
            image: c.Image,
            status: c.Status,
            state: c.State,
            ports: formatPorts(c.Ports),
            created: new Date((c.Created || 0) * 1000).toISOString(),
            size: c.SizeRw ? `${(c.SizeRw / 1024 / 1024).toFixed(1)} MB` : "",
            stats: null,
          }))
        : [];
      return { available: true, containers: list };
    } catch {
      // If socket failed, fall through to CLI
    }
  }

  // Method B: CLI
  try {
    const args = all ? ["ps", "-a", "--format", "{{json .}}"] : ["ps", "--format", "{{json .}}"];
    const { stdout } = await execFileAsync("docker", args, { timeout: 3000, encoding: "utf8" });
    const list = stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        try {
          const c = JSON.parse(line);
          return {
            id: c.ID,
            name: c.Names,
            image: c.Image,
            status: c.Status,
            state: c.State ? c.State.toLowerCase() : (c.Status && c.Status.startsWith("Up") ? "running" : "exited"),
            ports: c.Ports || "—",
            created: c.CreatedAt,
            size: c.Size || "",
            stats: null,
          };
        } catch {
          return null;
        }
      })
      .filter(Boolean);

    return { available: true, containers: list };
  } catch (err) {
    return { available: false, containers: [], message: `Failed to list containers: ${err.message}` };
  }
}

// ── Container Action (Start, Stop, Restart) ──────────────────────────────────
async function performContainerAction(id, action) {
  const status = await checkDockerAvailable();
  if (!status.available) {
    throw Object.assign(new Error("Docker is not available."), { statusCode: 503 });
  }

  // Method A: Docker Socket
  if (status.method === "socket") {
    try {
      const waitParam = action === "stop" || action === "restart" ? "?t=5" : "";
      await dockerSocketRequest(`/v1.41/containers/${id}/${action}${waitParam}`, "POST", null, 6000);
      return { success: true };
    } catch (err) {
      if (err.statusCode === 404) {
        throw Object.assign(new Error("Container not found."), { statusCode: 404 });
      }
      throw err;
    }
  }

  // Method B: CLI
  try {
    await execFileAsync("docker", [action, id], { timeout: 8000 });
    return { success: true };
  } catch (err) {
    if (err.stderr && err.stderr.includes("No such container")) {
      throw Object.assign(new Error("Container not found."), { statusCode: 404 });
    }
    throw Object.assign(new Error(`Failed to ${action} container: ${err.message}`), { statusCode: 500 });
  }
}

// ── Container Logs ──────────────────────────────────────────────────────────
async function getContainerLogs(id, tail = 100) {
  const status = await checkDockerAvailable();
  if (!status.available) {
    throw Object.assign(new Error("Docker is not available."), { statusCode: 503 });
  }

  if (status.method === "socket") {
    try {
      const raw = await dockerSocketRequest(
        `/v1.41/containers/${id}/logs?stdout=1&stderr=1&tail=${tail}&timestamps=0`,
        "GET",
        null,
        3000
      );
      // Docker multiplexed log stream has 8-byte headers per frame in raw stream, or plain text
      let cleaned = typeof raw === "string" ? raw : String(raw || "");
      cleaned = cleaned.replace(/[\u0000-\u0008\u000B-\u001F]/g, "");
      return cleaned || "No logs recorded.";
    } catch (err) {
      if (err.statusCode === 404) {
        throw Object.assign(new Error("Container not found."), { statusCode: 404 });
      }
    }
  }

  try {
    const { stdout, stderr } = await execFileAsync("docker", ["logs", "--tail", String(tail), id], {
      timeout: 4000,
      encoding: "utf8",
    });
    return stdout || stderr || "No logs recorded.";
  } catch (err) {
    throw Object.assign(new Error(`Failed to get container logs: ${err.message}`), { statusCode: 500 });
  }
}

// ── Inspect Container ───────────────────────────────────────────────────────
async function inspectContainer(id) {
  const status = await checkDockerAvailable();
  if (!status.available) {
    throw Object.assign(new Error("Docker is not available."), { statusCode: 503 });
  }

  if (status.method === "socket") {
    try {
      const data = await dockerSocketRequest(`/v1.41/containers/${id}/json`, "GET", null, 2500);
      return data;
    } catch (err) {
      if (err.statusCode === 404) {
        throw Object.assign(new Error("Container not found."), { statusCode: 404 });
      }
    }
  }

  try {
    const { stdout } = await execFileAsync("docker", ["inspect", id], { timeout: 3000, encoding: "utf8" });
    const parsed = JSON.parse(stdout);
    return parsed[0] || {};
  } catch (err) {
    throw Object.assign(new Error(`Failed to inspect container: ${err.message}`), { statusCode: 500 });
  }
}

// ── Docker Info for Infrastructure & Monitoring ─────────────────────────────
async function getDockerEngineInfo() {
  const status = await checkDockerAvailable();
  if (!status.available) {
    return { available: false, version: null, containers_running: 0, containers_total: 0 };
  }

  if (status.method === "socket") {
    try {
      const info = await dockerSocketRequest("/v1.41/info", "GET", null, 2000);
      return {
        available: true,
        version: info.ServerVersion || status.info || "Docker Engine",
        containers_running: info.ContainersRunning || 0,
        containers_total: info.Containers || 0,
      };
    } catch {}
  }

  try {
    const { stdout: psOut } = await execFileAsync("docker", ["ps", "-q"], { timeout: 2000 });
    const { stdout: psAll } = await execFileAsync("docker", ["ps", "-aq"], { timeout: 2000 });
    return {
      available: true,
      version: status.info || "Docker CLI",
      containers_running: psOut.trim().split("\n").filter(Boolean).length,
      containers_total: psAll.trim().split("\n").filter(Boolean).length,
    };
  } catch {
    return { available: true, version: status.info, containers_running: 0, containers_total: 0 };
  }
}

module.exports = {
  checkDockerAvailable,
  listContainers,
  performContainerAction,
  getContainerLogs,
  inspectContainer,
  getDockerEngineInfo,
};
