const express = require("express");
const crypto = require("crypto");
const db = require("../db");
const { text, logActivity } = require("../helpers");

const router = express.Router();

// ── Encryption at rest for GitHub tokens ────────────────────────────────────
const ENC_KEY = crypto
  .createHash("sha256")
  .update(process.env.ENCRYPTION_KEY || process.env.SESSION_SECRET || "flowforge-credential-key-fallback")
  .digest();

function encrypt(plaintext) {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", ENC_KEY, iv);
  let encrypted = cipher.update(plaintext, "utf8", "hex");
  encrypted += cipher.final("hex");
  return iv.toString("hex") + ":" + encrypted;
}

function decrypt(ciphertext) {
  const [ivHex, enc] = ciphertext.split(":");
  if (!ivHex || !enc) throw new Error("Invalid ciphertext structure");
  const decipher = crypto.createDecipheriv("aes-256-cbc", ENC_KEY, Buffer.from(ivHex, "hex"));
  let decrypted = decipher.update(enc, "hex", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

// ── GitHub API fetcher with error & rate-limit handling ───────────────────────
async function ghFetch(token, path) {
  try {
    const res = await fetch(`https://api.github.com${path}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "FlowForge-DevOps-Platform/1.0",
      },
    });

    if (res.status === 401) {
      throw Object.assign(new Error("Invalid or expired GitHub Personal Access Token."), { status: 401 });
    }
    if (res.status === 403) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      if (remaining === "0") {
        const reset = res.headers.get("x-ratelimit-reset");
        const resetTime = reset ? new Date(Number(reset) * 1000).toLocaleTimeString() : "shortly";
        throw Object.assign(new Error(`GitHub API rate limit exceeded. Resets at ${resetTime}.`), { status: 429 });
      }
      throw Object.assign(new Error("GitHub API access forbidden. Ensure your token has 'repo' and 'read:user' scopes."), { status: 403 });
    }
    if (res.status === 404) {
      throw Object.assign(new Error("GitHub resource not found."), { status: 404 });
    }
    if (!res.ok) {
      throw Object.assign(new Error(`GitHub API returned status ${res.status}.`), { status: res.status });
    }

    const data = await res.json();
    return { data, headers: res.headers };
  } catch (err) {
    if (err.status) throw err;
    if (err.name === "TypeError" || err.code === "ENOTFOUND" || err.code === "ECONNREFUSED") {
      throw Object.assign(new Error("Unable to reach GitHub API. Check your internet connection or GitHub service status."), { status: 502 });
    }
    throw err;
  }
}

async function ghFetchData(token, path) {
  const result = await ghFetch(token, path);
  return result.data;
}

function getToken(userId) {
  const row = db.prepare("SELECT token_enc FROM github_connections WHERE user_id = ?").get(userId);
  if (!row) return null;
  try { return decrypt(row.token_enc); } catch { return null; }
}

// ── GET /api/github/status ──────────────────────────────────────────────────
router.get("/status", (req, res) => {
  const conn = db.prepare("SELECT username, avatar_url, scopes, connected_at FROM github_connections WHERE user_id = ?").get(req.user.id);
  if (!conn) {
    return res.json({ connected: false, status: "not_connected" });
  }

  const repoCount = db.prepare("SELECT COUNT(*) n FROM repositories WHERE user_id = ?").get(req.user.id).n;
  res.json({
    connected: true,
    status: "connected",
    username: conn.username,
    avatar_url: conn.avatar_url || "",
    scopes: conn.scopes || "",
    connected_at: conn.connected_at,
    repo_count: repoCount,
    repository_access: true,
  });
});

// ── POST /api/github/connect ────────────────────────────────────────────────
router.post("/connect", async (req, res, next) => {
  try {
    const token = text(req.body.token, 500);
    if (!token || token.length < 8) {
      return res.status(400).json({ error: "GitHub Personal Access Token is required (minimum 8 characters)." });
    }

    // 1. Verify authenticated user identity with GitHub
    const { data: user, headers } = await ghFetch(token, "/user");
    const scopes = headers.get("x-oauth-scopes") || "repo";

    // 2. Verify repository access permissions
    await ghFetch(token, "/user/repos?per_page=1&affiliation=owner,collaborator");

    // 3. Encrypt and persist credentials
    const tokenEnc = encrypt(token);

    db.prepare(`
      INSERT INTO github_connections(user_id, token_enc, username, avatar_url, scopes)
      VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        token_enc = excluded.token_enc,
        username = excluded.username,
        avatar_url = excluded.avatar_url,
        scopes = excluded.scopes,
        connected_at = CURRENT_TIMESTAMP
    `).run(req.user.id, tokenEnc, user.login, user.avatar_url || "", scopes);

    logActivity(db, req.user.id, "github_connected", `Connected GitHub account: ${user.login}`);

    // Return safe status without token
    res.json({
      connected: true,
      status: "connected",
      username: user.login,
      avatar_url: user.avatar_url || "",
      scopes,
      repository_access: true,
    });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// ── POST /api/github/disconnect ─────────────────────────────────────────────
router.post("/disconnect", (req, res) => {
  db.prepare("DELETE FROM github_connections WHERE user_id = ?").run(req.user.id);
  db.prepare("DELETE FROM repositories WHERE user_id = ?").run(req.user.id);
  logActivity(db, req.user.id, "github_disconnected", "Disconnected GitHub account and cleared repositories");
  res.json({ connected: false, message: "GitHub account and tracked repositories disconnected successfully." });
});

// ── GET /api/github/search-repos ────────────────────────────────────────────
router.get("/search-repos", async (req, res, next) => {
  try {
    const token = getToken(req.user.id);
    if (!token) return res.status(400).json({ error: "GitHub account is not connected. Please connect with a Personal Access Token first." });

    const q = text(req.query.q, 100).toLowerCase();
    const repos = await ghFetchData(token, "/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member");

    let list = repos.map(r => ({
      github_id: r.id,
      full_name: r.full_name,
      name: r.name,
      description: r.description || "",
      html_url: r.html_url,
      default_branch: r.default_branch || "main",
      private: !!r.private,
      language: r.language || "",
      updated_at: r.updated_at,
      stargazers_count: r.stargazers_count || 0,
    }));

    if (q) {
      list = list.filter(r => r.name.toLowerCase().includes(q) || r.full_name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q));
    }

    res.json({ repos: list });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// ── POST /api/github/repos ──────────────────────────────────────────────────
router.post("/repos", async (req, res, next) => {
  try {
    const token = getToken(req.user.id);
    if (!token) return res.status(400).json({ error: "GitHub account is not connected." });

    const githubId = Number(req.body.github_id);
    const fullName = text(req.body.full_name, 200);
    if (!fullName) return res.status(400).json({ error: "GitHub repository full_name (e.g. owner/repo) is required." });

    // Fetch fresh repo details from GitHub
    const repo = await ghFetchData(token, `/repos/${fullName}`);

    db.prepare(`
      INSERT INTO repositories(user_id, github_id, full_name, name, description, html_url, default_branch, private, language)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, github_id) DO UPDATE SET
        full_name = excluded.full_name,
        name = excluded.name,
        description = excluded.description,
        html_url = excluded.html_url,
        default_branch = excluded.default_branch,
        private = excluded.private,
        language = excluded.language
    `).run(
      req.user.id,
      repo.id,
      repo.full_name,
      repo.name,
      repo.description || "",
      repo.html_url,
      repo.default_branch || "main",
      repo.private ? 1 : 0,
      repo.language || ""
    );

    const saved = db.prepare("SELECT * FROM repositories WHERE user_id = ? AND github_id = ?").get(req.user.id, repo.id);
    logActivity(db, req.user.id, "repo_connected", `Connected repository: ${repo.full_name}`, "", "repository", saved.id);
    res.status(201).json({ repo: saved });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// ── GET /api/github/repos ───────────────────────────────────────────────────
router.get("/repos", (req, res) => {
  const repos = db.prepare("SELECT * FROM repositories WHERE user_id = ? ORDER BY connected_at DESC").all(req.user.id);
  res.json({ repos });
});

// ── GET /api/github/repos/:id ───────────────────────────────────────────────
router.get("/repos/:id", async (req, res, next) => {
  try {
    const repo = db.prepare("SELECT * FROM repositories WHERE id = ? AND user_id = ?").get(Number(req.params.id), req.user.id);
    if (!repo) return res.status(404).json({ error: "Repository not found." });

    const token = getToken(req.user.id);
    if (!token) return res.status(400).json({ error: "GitHub account is not connected." });

    const [branches, commits, pulls] = await Promise.all([
      ghFetchData(token, `/repos/${repo.full_name}/branches?per_page=30`).catch(() => []),
      ghFetchData(token, `/repos/${repo.full_name}/commits?per_page=20`).catch(() => []),
      ghFetchData(token, `/repos/${repo.full_name}/pulls?state=open&per_page=20`).catch(() => []),
    ]);

    res.json({
      repo,
      branches: branches.map(b => ({ name: b.name, sha: b.commit?.sha })),
      commits: commits.map(c => ({
        sha: c.sha,
        message: c.commit?.message || "",
        author: c.commit?.author?.name || c.author?.login || "",
        avatar: c.author?.avatar_url || "",
        date: c.commit?.author?.date || "",
      })),
      pull_requests: pulls.map(pr => ({
        number: pr.number,
        title: pr.title,
        state: pr.state,
        author: pr.user?.login || "",
        created_at: pr.created_at,
        html_url: pr.html_url,
      })),
    });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// ── DELETE /api/github/repos/:id ────────────────────────────────────────────
router.delete("/repos/:id", (req, res) => {
  const repo = db.prepare("SELECT full_name FROM repositories WHERE id=? AND user_id=?").get(Number(req.params.id), req.user.id);
  const r = db.prepare("DELETE FROM repositories WHERE id = ? AND user_id = ?").run(Number(req.params.id), req.user.id);
  if (!r.changes) return res.status(404).json({ error: "Repository not found." });

  if (repo) logActivity(db, req.user.id, "repo_disconnected", `Disconnected repository: ${repo.full_name}`, "", "repository", Number(req.params.id));
  res.status(204).end();
});

module.exports = router;
module.exports.getToken = getToken;
module.exports.ghFetch = ghFetch;
module.exports.encrypt = encrypt;
module.exports.decrypt = decrypt;
