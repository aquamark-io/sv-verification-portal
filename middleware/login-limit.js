/**
 * Member sign-in lockout (same file in both portals). Failed attempts are counted two ways,
 * over a rolling 15 minutes:
 *   - per IP address: 5 failures, then that address is blocked
 *   - per email:       5 failures, then that account is blocked (stops password guessing from many IPs)
 * A successful sign-in clears the email's count. Counts are in memory, so a restart clears them.
 * Needs app.set('trust proxy', 1) in server.js so req.ip is the visitor's address, not Render's proxy.
 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_IP = 5;
const MAX_PER_EMAIL = 5;

const byIp = new Map();
const byEmail = new Map();

function recent(map, key) {
  const now = Date.now();
  const list = (map.get(key) || []).filter(t => now - t < WINDOW_MS);
  if (list.length) map.set(key, list); else map.delete(key);
  return list;
}

function blocked(ip, email) {
  return recent(byIp, ip).length >= MAX_PER_IP || (!!email && recent(byEmail, email).length >= MAX_PER_EMAIL);
}

function recordFailure(ip, email) {
  byIp.set(ip, [...recent(byIp, ip), Date.now()]);
  if (email) byEmail.set(email, [...recent(byEmail, email), Date.now()]);
}

function recordSuccess(email) {
  if (email) byEmail.delete(email);
}

// Keep memory bounded if a bot sprays many addresses.
setInterval(() => {
  for (const k of [...byIp.keys()]) recent(byIp, k);
  for (const k of [...byEmail.keys()]) recent(byEmail, k);
}, WINDOW_MS).unref();

module.exports = { blocked, recordFailure, recordSuccess };
