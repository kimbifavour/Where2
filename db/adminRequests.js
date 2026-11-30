// Storage for "request admin access" submissions.
//
// If the optional `admin_requests` table exists (db/migrations/001_admin_requests.sql)
// it is used. Otherwise requests are kept in a JSON file on the server, so the
// feature works without any database schema change. Approving a request always
// sets users.role = 'admin', which is an existing column.
//
// NOTE: on hosts with an ephemeral filesystem (e.g. Railway without a volume)
// the JSON file is wiped on redeploy/restart; pending requests would be lost,
// but approved admins are unaffected because their role lives in the database.

const fs = require('fs/promises');
const path = require('path');
const { query, pool } = require('./database');

const FILE_PATH = process.env.ADMIN_REQUESTS_FILE
  || path.join(__dirname, '..', 'data', 'admin-requests.json');
const TABLE_CHECK_INTERVAL_MS = 5 * 60 * 1000;

class PendingRequestError extends Error {
  constructor() {
    super('A request is already pending for this user.');
    this.code = 'ADMIN_REQUEST_PENDING';
  }
}

// ---------------------------------------------------------------------------
// Which backend?
// ---------------------------------------------------------------------------

let tableCheck = { value: null, at: 0 };

async function useTable() {
  if (tableCheck.value !== null && Date.now() - tableCheck.at < TABLE_CHECK_INTERVAL_MS) {
    return tableCheck.value;
  }
  const [rows] = await query("SHOW TABLES LIKE 'admin_requests'");
  tableCheck = { value: rows.length > 0, at: Date.now() };
  return tableCheck.value;
}

// ---------------------------------------------------------------------------
// JSON file backend
// ---------------------------------------------------------------------------

// All file reads/writes go through this queue so concurrent requests can't
// interleave and overwrite each other.
let fileQueue = Promise.resolve();
function withFile(task) {
  const run = fileQueue.then(async () => {
    const data = await readFile();
    const result = await task(data);
    if (result && result.save) await writeFile(data);
    return result ? result.value : undefined;
  });
  fileQueue = run.catch(() => {});
  return run;
}

async function readFile() {
  try {
    const parsed = JSON.parse(await fs.readFile(FILE_PATH, 'utf8'));
    return { nextId: Number(parsed.nextId) || 1, requests: Array.isArray(parsed.requests) ? parsed.requests : [] };
  } catch (error) {
    if (error.code === 'ENOENT') return { nextId: 1, requests: [] };
    throw error;
  }
}

async function writeFile(data) {
  await fs.mkdir(path.dirname(FILE_PATH), { recursive: true });
  const tmp = `${FILE_PATH}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, FILE_PATH); // atomic replace
}

const fileStore = {
  async latestForUser(userId) {
    return withFile((data) => {
      const mine = data.requests.filter((r) => r.user_id === userId);
      return { value: mine.length ? mine[mine.length - 1] : null };
    });
  },

  async create(userId, reason) {
    return withFile((data) => {
      if (data.requests.some((r) => r.user_id === userId && r.status === 'pending')) {
        throw new PendingRequestError();
      }
      const request = {
        id: data.nextId++,
        user_id: userId,
        reason,
        status: 'pending',
        created_at: new Date().toISOString(),
        reviewed_by: null,
        reviewed_at: null,
      };
      data.requests.push(request);
      return { save: true, value: request };
    });
  },

  async listPending() {
    return withFile((data) => ({ value: data.requests.filter((r) => r.status === 'pending') }));
  },

  async review(requestId, decision, reviewerId) {
    return withFile(async (data) => {
      const request = data.requests.find((r) => r.id === requestId && r.status === 'pending');
      if (!request) return { value: null };
      if (decision === 'approve') {
        // Role first: if this fails, the request stays pending and can be retried.
        await query("UPDATE users SET role = 'admin' WHERE id = ?", [request.user_id]);
      }
      request.status = decision === 'approve' ? 'approved' : 'denied';
      request.reviewed_by = reviewerId;
      request.reviewed_at = new Date().toISOString();
      return { save: true, value: request };
    });
  },

  async closePendingForUser(userId, reviewerId) {
    return withFile((data) => {
      const pending = data.requests.filter((r) => r.user_id === userId && r.status === 'pending');
      pending.forEach((r) => {
        r.status = 'approved';
        r.reviewed_by = reviewerId;
        r.reviewed_at = new Date().toISOString();
      });
      return { save: pending.length > 0 };
    });
  },
};

// ---------------------------------------------------------------------------
// Database table backend (used only if admin_requests exists)
// ---------------------------------------------------------------------------

const tableStore = {
  async latestForUser(userId) {
    const [[row]] = await query(
      `SELECT id, user_id, reason, status, created_at, reviewed_at
       FROM admin_requests WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      [userId]
    );
    return row || null;
  },

  async create(userId, reason) {
    try {
      const [result] = await query('INSERT INTO admin_requests (user_id, reason) VALUES (?, ?)', [userId, reason]);
      return { id: result.insertId };
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') throw new PendingRequestError();
      throw error;
    }
  },

  async listPending() {
    const [rows] = await query(
      "SELECT id, user_id, reason, created_at FROM admin_requests WHERE status = 'pending' ORDER BY created_at, id"
    );
    return rows;
  },

  async review(requestId, decision, reviewerId) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [[request]] = await connection.execute(
        "SELECT id, user_id FROM admin_requests WHERE id = ? AND status = 'pending' FOR UPDATE",
        [requestId]
      );
      if (!request) {
        await connection.rollback();
        return null;
      }
      await connection.execute(
        'UPDATE admin_requests SET status = ?, reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP WHERE id = ?',
        [decision === 'approve' ? 'approved' : 'denied', reviewerId, requestId]
      );
      if (decision === 'approve') {
        await connection.execute("UPDATE users SET role = 'admin' WHERE id = ?", [request.user_id]);
      }
      await connection.commit();
      return request;
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw error;
    } finally {
      connection.release();
    }
  },

  async closePendingForUser(userId, reviewerId) {
    await query(
      `UPDATE admin_requests SET status = 'approved', reviewed_by = ?, reviewed_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND status = 'pending'`,
      [reviewerId, userId]
    );
  },
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function store() {
  return (await useTable()) ? tableStore : fileStore;
}

module.exports = {
  PendingRequestError,
  latestForUser: async (userId) => (await store()).latestForUser(Number(userId)),
  create: async (userId, reason) => (await store()).create(Number(userId), reason || null),
  review: async (requestId, decision, reviewerId) => (await store()).review(Number(requestId), decision, Number(reviewerId)),
  closePendingForUser: async (userId, reviewerId) => (await store()).closePendingForUser(Number(userId), Number(reviewerId)),

  // Pending requests joined with the requester's name and email.
  // Requests from users that no longer exist are left out.
  async listPending() {
    const pending = await (await store()).listPending();
    if (!pending.length) return [];
    const ids = [...new Set(pending.map((r) => Number(r.user_id)))];
    const [users] = await query(
      `SELECT id, name, email, role FROM users WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    );
    const byId = new Map(users.map((u) => [Number(u.id), u]));
    return pending
      .filter((r) => byId.has(Number(r.user_id)) && byId.get(Number(r.user_id)).role !== 'admin')
      .map((r) => ({ ...r, name: byId.get(Number(r.user_id)).name, email: byId.get(Number(r.user_id)).email }));
  },
};
