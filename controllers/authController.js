const crypto = require('crypto');
const { User } = require('../models');
const { createToken } = require('../middleware/auth');
const emailVerification = require('../services/emailVerification');

async function issueVerificationCode(user) {
  const code = emailVerification.createCode();
  user.emailVerificationCodeHash = emailVerification.hashCode(code);
  user.emailVerificationExpiresAt = new Date(Date.now() + emailVerification.CODE_TTL_MS);
  user.emailVerificationAttempts = 0;
  await user.save();
  await emailVerification.sendVerificationEmail(user.email, code);
}

// POST /api/auth/login
exports.login = async (req, res, next) => {
  try {
    const { login, password } = req.body || {};

    if (!login || !password) {
      return res.status(400).json({ error: 'login and password are required' });
    }

    // String() matters: without it, a body like {"login": {"$ne": null}}
    // becomes a MongoDB operator instead of a username.
    // The password field is hidden by default (select: false), so ask for it.
    const user = await User.findOne({ login: String(login) }).select('+password');

    // Same message whether the login or the password was wrong, so the
    // response doesn't reveal which usernames exist.
    if (!user || !(await user.checkPassword(String(password)))) {
      return res.status(401).json({ error: 'Invalid login or password' });
    }

    if (user.emailVerified === false) {
      return res.status(403).json({ error: 'Please verify your email before logging in' });
    }

    res.status(200).json({ token: createToken(user), user });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/verify-email
exports.verifyEmail = async (req, res, next) => {
  try {
    const { email, code } = req.body || {};
    if (!email || !code || !/^\d{6}$/.test(String(code))) {
      return res.status(400).json({ error: 'A valid email and 6-digit code are required' });
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() })
      .select('+emailVerificationCodeHash +emailVerificationExpiresAt +emailVerificationAttempts');

    if (!user || user.emailVerified !== false) {
      return res.status(400).json({ error: 'Verification code is invalid or expired' });
    }
    if (user.emailVerificationAttempts >= emailVerification.MAX_CODE_ATTEMPTS) {
      return res.status(400).json({ error: 'Verification code is invalid or expired' });
    }

    const expectedHash = emailVerification.hashCode(String(code));
    const actualHash = user.emailVerificationCodeHash || '';
    const matches =
      actualHash.length === expectedHash.length &&
      crypto.timingSafeEqual(Buffer.from(actualHash), Buffer.from(expectedHash));
    if (
      !matches ||
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt.getTime() <= Date.now()
    ) {
      user.emailVerificationAttempts += 1;
      await user.save();
      return res.status(400).json({ error: 'Verification code is invalid or expired' });
    }

    user.emailVerified = true;
    user.emailVerificationCodeHash = undefined;
    user.emailVerificationExpiresAt = undefined;
    user.emailVerificationAttempts = 0;
    await user.save();

    res.status(200).json({ token: createToken(user), user });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/resend-verification
exports.resendVerification = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ error: 'email is required' });
    }

    if (!emailVerification.isConfigured()) {
      return res.status(503).json({ error: 'Email verification is not configured' });
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() })
      .select('+emailVerificationCodeHash +emailVerificationExpiresAt +emailVerificationAttempts');
    if (user && user.emailVerified === false) {
      await issueVerificationCode(user);
    }

    res.status(200).json({
      message: 'If the account needs verification, a new code has been sent'
    });
  } catch (err) {
    next(err);
  }
};
