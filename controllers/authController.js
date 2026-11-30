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

function codeMatches(code, actualHash) {
  const expectedHash = emailVerification.hashCode(code);
  return (
    typeof actualHash === 'string' &&
    actualHash.length === expectedHash.length &&
    crypto.timingSafeEqual(Buffer.from(actualHash), Buffer.from(expectedHash))
  );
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

    if (
      !codeMatches(String(code), user.emailVerificationCodeHash) ||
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

// POST /api/auth/forgot-password
exports.forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !email.trim()) {
      return res.status(400).json({ error: 'email is required' });
    }

    const normalizedEmail = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }
    if (!emailVerification.isConfigured()) {
      return res.status(503).json({ error: 'Password reset email is not configured' });
    }

    const user = await User.findOne({ email: normalizedEmail }).select(
      '+passwordResetCodeHash +passwordResetExpiresAt +passwordResetAttempts'
    );
    if (user && user.emailVerified !== false) {
      const code = emailVerification.createCode();
      user.passwordResetCodeHash = emailVerification.hashCode(code);
      user.passwordResetExpiresAt = new Date(Date.now() + emailVerification.CODE_TTL_MS);
      user.passwordResetAttempts = 0;
      await user.save();
      try {
        await emailVerification.sendPasswordResetEmail(user.email, code);
      } catch (err) {
        user.passwordResetCodeHash = undefined;
        user.passwordResetExpiresAt = undefined;
        user.passwordResetAttempts = 0;
        await user.save();
        throw err;
      }
    }

    res.status(200).json({
      message: 'If an account exists for that email, a password reset code has been sent'
    });
  } catch (err) {
    next(err);
  }
};

// POST /api/auth/reset-password
exports.resetPassword = async (req, res, next) => {
  try {
    const { email, code, newPassword } = req.body || {};
    if (
      typeof email !== 'string' ||
      !email.trim() ||
      typeof code !== 'string' ||
      !/^\d{6}$/.test(code) ||
      typeof newPassword !== 'string' ||
      !newPassword
    ) {
      return res.status(400).json({
        error: 'A valid email, 6-digit code, and new password are required'
      });
    }

    const user = await User.findOne({ email: email.trim().toLowerCase() }).select(
      '+passwordResetCodeHash +passwordResetExpiresAt +passwordResetAttempts'
    );
    if (!user || user.emailVerified === false) {
      return res.status(400).json({ error: 'Reset code is invalid or expired' });
    }

    const attempts = user.passwordResetAttempts || 0;
    const hasAttempts = attempts < emailVerification.MAX_CODE_ATTEMPTS;
    const isUnexpired =
      user.passwordResetExpiresAt && user.passwordResetExpiresAt.getTime() > Date.now();
    if (
      !hasAttempts ||
      !isUnexpired ||
      !codeMatches(code, user.passwordResetCodeHash)
    ) {
      if (hasAttempts) {
        user.passwordResetAttempts = attempts + 1;
        await user.save();
      }
      return res.status(400).json({ error: 'Reset code is invalid or expired' });
    }

    user.password = newPassword;
    user.passwordResetCodeHash = undefined;
    user.passwordResetExpiresAt = undefined;
    user.passwordResetAttempts = 0;
    await user.save();

    res.status(200).json({ message: 'Password reset successfully' });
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
