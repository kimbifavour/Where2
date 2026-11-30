const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../db/database');

const router = express.Router();

function redirectWithError(req, res, errorCode, page = '/login') {
  if (req.accepts('html')) {
    return res.redirect(`${page}?error=${encodeURIComponent(errorCode)}`);
  }
  return null;
}

// Starts a brand-new session for the signed-in user, discarding whatever
// account (if any) was signed in before in this browser.
function startUserSession(req, user) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.user = user;
      return resolve();
    });
  });
}

function ensureSessionUser(req, res, next) {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' });
  }
  next();
}

router.get('/me', (req, res) => {
  if (!req.session || !req.session.user) {
    return res.status(401).json({ ok: false, message: 'Not logged in' });
  }

  return res.json({ ok: true, user: req.session.user });
});

router.post('/register', async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '').trim();

  if (!name || !email || !password) {
  const redirect = redirectWithError(req, res, 'missing-registration-fields', '/register');
    if (redirect) return redirect;
    return res.status(400).json({ ok: false, message: 'Name, email, and password are required.' });
  }

  if (password.length < 6) {
  const redirect = redirectWithError(req, res, 'password-too-short', '/register');
    if (redirect) return redirect;
    return res.status(400).json({ ok: false, message: 'Password must be at least 6 characters.' });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 10);
    const [result] = await query(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [name, email, passwordHash, 'user']
    );

    await startUserSession(req, {
      id: result.insertId,
      name,
      email,
      role: 'user',
    });

    if (req.accepts('html')) {
      return res.redirect('/resources');
    }

    return res.status(201).json({ ok: true, user: req.session.user });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY' || /Duplicate entry/.test(error.message)) {
      const redirect = redirectWithError(req, res, 'email-already-registered', '/register');
      if (redirect) return redirect;
      return res.status(409).json({ ok: false, message: 'A user with that email already exists.' });
    }

    console.error('Register error:', error);
    const redirect = redirectWithError(req, res, 'registration-unavailable', '/register');
    if (redirect) return redirect;
    return res.status(500).json({ ok: false, message: 'Unable to create the account right now.' });
  }
});

router.post('/login', async (req, res) => {
  const body = req.body || {};
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '').trim();

  if (!email || !password) {
    const redirect = redirectWithError(req, res, 'missing-login-fields');
    if (redirect) return redirect;
    return res.status(400).json({ ok: false, message: 'Email and password are required.' });
  }

  try {
    const [rows] = await query('SELECT * FROM users WHERE email = ?', [email]);
    const user = rows[0];

    if (!user) {
      const redirect = redirectWithError(req, res, 'invalid-credentials');
      if (redirect) return redirect;
      return res.status(401).json({ ok: false, message: 'Invalid email or password.' });
    }

    const isValid = await bcrypt.compare(password, user.password_hash);
    if (!isValid) {
      const redirect = redirectWithError(req, res, 'invalid-credentials');
      if (redirect) return redirect;
      return res.status(401).json({ ok: false, message: 'Invalid email or password.' });
    }

    await startUserSession(req, {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
    });

    if (req.accepts('html')) {
      return res.redirect('/resources');
    }

    return res.json({ ok: true, user: req.session.user });
  } catch (error) {
    console.error('Login error:', error);
    const redirect = redirectWithError(req, res, 'login-unavailable');
    if (redirect) return redirect;
    return res.status(500).json({ ok: false, message: 'Unable to log in right now.' });
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      console.error('Logout error:', error);
      return res.status(500).json({ ok: false, message: 'Unable to log out.' });
    }

    if (req.accepts('html')) {
      return res.redirect('/login');
    }

    return res.json({ ok: true, message: 'Logged out successfully.' });
  });
});

router.get('/logout', (req, res) => {
  req.session.destroy((error) => {
    if (error) {
      console.error('Logout error:', error);
    }
    res.redirect('/login');
  });
});

module.exports = router;
