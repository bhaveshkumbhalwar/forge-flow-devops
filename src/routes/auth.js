const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const { text, validEmail } = require("../helpers");

const router = express.Router();

function userFor(req) {
  return req.session.userId
    ? db.prepare("SELECT id, name, email FROM users WHERE id = ?").get(req.session.userId) || null
    : null;
}

router.get("/me", (req, res) => res.json({ user: userFor(req) }));

router.post("/register", async (req, res, next) => {
  try {
    const name = text(req.body.name, 80);
    const email = text(req.body.email, 254).toLowerCase();
    const password = req.body.password;

    if (name.length < 2) return res.status(400).json({ error: "Name must contain at least 2 characters." });
    if (!validEmail(email)) return res.status(400).json({ error: "Enter a valid email address." });
    if (typeof password !== "string" || password.length < 8 || password.length > 72)
      return res.status(400).json({ error: "Password must be 8–72 characters." });
    if (db.prepare("SELECT id FROM users WHERE email = ?").get(email))
      return res.status(409).json({ error: "An account with this email already exists." });

    const hash = await bcrypt.hash(password, 10);
    const result = db.prepare("INSERT INTO users(name, email, password_hash) VALUES(?,?,?)").run(name, email, hash);
    req.session.userId = Number(result.lastInsertRowid);

    // Seed default environments for new user
    const envs = [
      { name: "Development", slug: "development", description: "Development environment" },
      { name: "Staging", slug: "staging", description: "Staging / pre-production environment" },
      { name: "Production", slug: "production", description: "Production environment" },
    ];
    for (const env of envs) {
      db.prepare("INSERT OR IGNORE INTO environments(user_id, name, slug, description) VALUES(?,?,?,?)")
        .run(req.session.userId, env.name, env.slug, env.description);
    }

    req.session.save((err) => {
      if (err) return next(err);
      res.status(201).json({ user: userFor(req) });
    });
  } catch (e) {
    next(e);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const email = text(req.body.email, 254).toLowerCase();
    const password = req.body.password;
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);

    if (!user || typeof password !== "string" || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    req.session.userId = user.id;

    // Ensure environments exist for this user
    const envCount = db.prepare("SELECT COUNT(*) n FROM environments WHERE user_id = ?").get(user.id).n;
    if (envCount === 0) {
      const envs = [
        { name: "Development", slug: "development", description: "Development environment" },
        { name: "Staging", slug: "staging", description: "Staging / pre-production environment" },
        { name: "Production", slug: "production", description: "Production environment" },
      ];
      for (const env of envs) {
        db.prepare("INSERT OR IGNORE INTO environments(user_id, name, slug, description) VALUES(?,?,?,?)")
          .run(user.id, env.name, env.slug, env.description);
      }
    }

    req.session.save((err) => {
      if (err) return next(err);
      res.json({ user: { id: user.id, name: user.name, email: user.email } });
    });
  } catch (e) {
    next(e);
  }
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("taskflow.sid");
    res.status(204).end();
  });
});

module.exports = router;
module.exports.userFor = userFor;
