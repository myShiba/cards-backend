const { User } = require('../models');
const emailVerification = require('../services/emailVerification');

// POST /api/users
exports.createUser = async (req, res, next) => {
  try {
    const {
      firstName = '',
      lastName = '',
      shelterName = '',
      login,
      password,
      email,
      role = 'user'
    } = req.body || {};

    if (!['user', 'shelter'].includes(role)) {
      return res.status(400).json({ error: 'role must be user or shelter' });
    }
    if (
      role === 'user' &&
      (typeof firstName !== 'string' ||
        !firstName.trim() ||
        typeof lastName !== 'string' ||
        !lastName.trim())
    ) {
      return res.status(400).json({ error: 'firstName and lastName are required for user accounts' });
    }
    if (role === 'shelter' && (typeof shelterName !== 'string' || !shelterName.trim())) {
      return res.status(400).json({ error: 'shelterName is required for shelters' });
    }
    if (!login || !password) {
      return res.status(400).json({ error: 'login and password are required' });
    }

    if (await User.exists({ login: String(login) })) {
      return res.status(409).json({ error: 'A user with that login already exists' });
    }

    if (!email) {
      return res.status(400).json({ error: 'email is required' });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return res.status(400).json({ error: 'A valid email address is required' });
    }

    if (!emailVerification.isConfigured()) {
      return res.status(503).json({ error: 'Email verification is not configured' });
    }

    if (await User.exists({ email: normalizedEmail })) {
      return res.status(409).json({ error: 'A user with that email already exists' });
    }

    const code = emailVerification.createCode();

    // Public registration supports only regular users and shelters; privileged
    // roles cannot be assigned through this endpoint.
    // The password is hashed by the User model before it is saved.
    const user = await User.create({
      firstName: role === 'user' ? firstName.trim() : '',
      lastName: role === 'user' ? lastName.trim() : '',
      shelterName: role === 'shelter' ? shelterName.trim() : '',
      login: String(login),
      password: String(password),
      email: normalizedEmail,
      role,
      emailVerified: false,
      emailVerificationCodeHash: emailVerification.hashCode(code),
      emailVerificationExpiresAt: new Date(Date.now() + emailVerification.CODE_TTL_MS),
      emailVerificationAttempts: 0
    });

    try {
      await emailVerification.sendVerificationEmail(user.email, code);
    } catch (err) {
      await User.deleteOne({ _id: user._id });
      throw err;
    }

    res
      .status(201)
      .location(`/api/users/${user._id}`)
      .json({ message: 'Verification code sent', email: user.email });
  } catch (err) {
    next(err);
  }
};

// GET /api/users/:userId
exports.getUser = async (req, res, next) => {
  try {
    const user = await User.findById(req.params.userId).lean();

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    res.status(200).json(user);
  } catch (err) {
    next(err);
  }
};
