/**
 * In-process SSE hub — one connection set per authenticated user id.
 * Safe for single-node deploy; reconnect + REST polling remain the fallback.
 */

/** @type {Map<string, Set<import('http').ServerResponse>>} */
const connectionsByUser = new Map();

const HEARTBEAT_MS = 25000;
/** Identity is re-checked on every second heartbeat (about 50 s). */
const REVALIDATE_EVERY = 2;

function userKey(userId) {
  return String(userId);
}

/**
 * @param {string | number} userId
 * @param {import('http').ServerResponse} res
 */
function subscribe(userId, res) {
  const key = userKey(userId);
  if (!connectionsByUser.has(key)) connectionsByUser.set(key, new Set());
  connectionsByUser.get(key).add(res);

  res.on("close", () => unsubscribe(userId, res));
  res.on("error", () => unsubscribe(userId, res));
}

/**
 * @param {string | number} userId
 * @param {import('http').ServerResponse} res
 */
function unsubscribe(userId, res) {
  const key = userKey(userId);
  const set = connectionsByUser.get(key);
  if (!set) return;
  set.delete(res);
  if (set.size === 0) connectionsByUser.delete(key);
}

/**
 * @param {string | number} userId
 * @param {object} payload — sanitized notification for client
 */
function publish(userId, payload) {
  const key = userKey(userId);
  const set = connectionsByUser.get(key);
  if (!set || set.size === 0) return;

  const data = JSON.stringify({
    event: "notification",
    notification: payload,
    unreadDelta: payload?.isRead ? 0 : 1,
  });
  const chunk = `event: notification\ndata: ${data}\n\n`;

  for (const res of [...set]) {
    try {
      if (res.writableEnded) {
        unsubscribe(userId, res);
        continue;
      }
      res.write(chunk);
    } catch {
      unsubscribe(userId, res);
    }
  }
}

function publishHeartbeat(res) {
  try {
    res.write(`: ping ${Date.now()}\n\n`);
  } catch {
    /* closed */
  }
}

/**
 * Keep the stream alive and, with `isStillValid`, end it once the identity it was opened with no longer
 * holds (disabled account, revoked session, changed role). The browser reconnects and is authenticated again.
 * A failed check (database hiccup) keeps the stream; the next one decides.
 * @param {import('http').ServerResponse} res
 * @param {{ isStillValid?: () => Promise<boolean>, intervalMs?: number }} [options]
 */
function startHeartbeat(res, { isStillValid = null, intervalMs = HEARTBEAT_MS } = {}) {
  let beats = 0;
  let checking = false;
  const id = setInterval(async () => {
    publishHeartbeat(res);
    beats += 1;
    if (!isStillValid || checking || beats % REVALIDATE_EVERY !== 0) return;
    checking = true;
    try {
      if ((await isStillValid()) === false) endStream(res);
    } catch {
      /* keep the stream; retried on the next check */
    } finally {
      checking = false;
    }
  }, intervalMs);
  id.unref?.();
  res.on("close", () => clearInterval(id));
}

function endStream(res) {
  try {
    if (!res.writableEnded) res.end();
  } catch {
    /* closed */
  }
}

/** End every open stream of a user at once (password change or reset). */
function disconnectUser(userId) {
  const set = connectionsByUser.get(userKey(userId));
  if (!set) return 0;
  const open = [...set];
  for (const res of open) {
    unsubscribe(userId, res);
    endStream(res);
  }
  return open.length;
}

function connectionCount(userId) {
  return connectionsByUser.get(userKey(userId))?.size || 0;
}

/** True when the user has at least one live SSE notification stream open. */
function isUserOnline(userId) {
  return connectionCount(userId) > 0;
}

module.exports = {
  subscribe,
  unsubscribe,
  publish,
  startHeartbeat,
  disconnectUser,
  connectionCount,
  isUserOnline,
};
