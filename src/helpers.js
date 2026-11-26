// Shared helpers used across routes
function text(v, max = 2000) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function validEmail(v) {
  return typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
}

function logActivity(db, userId, type, title, detail = "", entityType = "", entityId = null) {
  db.prepare(
    "INSERT INTO activity_log(user_id, type, title, detail, entity_type, entity_id) VALUES(?,?,?,?,?,?)"
  ).run(userId, type, title, detail, entityType, entityId);
}

module.exports = { text, validEmail, logActivity };
