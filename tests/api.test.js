import { describe, test, beforeAll, afterAll, afterEach, expect, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { createServer } from 'node:http';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { io as connectSocket } from 'socket.io-client';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { User, Dog, Inquiry, Message, PurchaseRequest } from '../models';

const emailVerification = require('../services/emailVerification');
const uploadDir = path.join(os.tmpdir(), `mern-cards-api-tests-${process.pid}`);
let mongoServer;
let app;
let socketServer;
let realtimeServer;
let socketUrl;
const openSockets = new Set();
const verificationCodes = new Map();
const passwordResetCodes = new Map();

beforeAll(async () => {
  // A throwaway MongoDB that lives in memory for the length of the test run
  mongoServer = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongoServer.getUri();
  process.env.JWT_SECRET = 'test-secret';
  process.env.DOG_UPLOAD_DIR = uploadDir;
  vi.spyOn(emailVerification, 'isConfigured').mockReturnValue(true);
  vi.spyOn(emailVerification, 'sendVerificationEmail').mockImplementation(async (email, code) => {
    verificationCodes.set(email, code);
  });
  vi.spyOn(emailVerification, 'sendPasswordResetEmail').mockImplementation(async (email, code) => {
    passwordResetCodes.set(email, code);
  });

  // Important: load the app AFTER setting the environment variables
  app = require('../server');
  const attachSocketServer = require('../services/socketServer');
  realtimeServer = createServer(app);
  socketServer = attachSocketServer(realtimeServer, app);
  await new Promise((resolve) => realtimeServer.listen(0, '127.0.0.1', resolve));
  socketUrl = `http://127.0.0.1:${realtimeServer.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => socketServer.close(resolve));
  await mongoose.disconnect();
  await mongoServer.stop();
  await fs.rm(uploadDir, { recursive: true, force: true });
});

afterEach(async () => {
  for (const socket of openSockets) socket.disconnect();
  openSockets.clear();
  await Message.deleteMany({});
  await Inquiry.deleteMany({});
  await PurchaseRequest.deleteMany({});
  await User.deleteMany({});
  await Dog.deleteMany({});
  verificationCodes.clear();
  passwordResetCodes.clear();
});

// --- Helpers --------------------------------------------------------------

// Registers and verifies a user through the API, returning { token, user }
const register = async (login = 'tester', password = 'secret123', role = 'user') => {
  const email = `${login}@example.test`;
  const res = await request(app)
    .post('/api/users')
    .send({
      login,
      password,
      ...(role === 'shelter'
        ? { shelterName: 'Test Shelter' }
        : { firstName: 'Test', lastName: 'User' }),
      email,
      role
    });
  if (res.status !== 201) return res.body;
  const verification = await request(app)
    .post('/api/auth/verify-email')
    .send({ email, code: verificationCodes.get(email) });
  return verification.body;
};

const auth = (token) => ({ Authorization: `Bearer ${token}` });

const connectAuthedSocket = (token) =>
  new Promise((resolve, reject) => {
    const socket = connectSocket(socketUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false
    });
    openSockets.add(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });

const sampleDog = {
  name: 'Rex',
  breed: 'Labrador Retriever',
  age: 3,
  gender: 'male',
  size: 'large',
  location: 'Orlando, FL',
  intakeDate: '2025-01-15',
  price: 250
};

// --- Tests ----------------------------------------------------------------

describe('Health check', () => {
  test('GET /api/ping returns 200 and a message', async () => {
    const res = await request(app).get('/api/ping');
    expect(res.status).toBe(200);
    expect(res.body.message).toBe('Hello World');
  });
});

describe('Registration', () => {
  test('POST /api/users creates an unverified user and sends a code without a token', async () => {
    const res = await request(app).post('/api/users').send({
      login: 'newuser',
      password: 'password123',
      firstName: 'New',
      lastName: 'User',
      email: 'new@user.com'
    });

    expect(res.status).toBe(201);
    expect(res.body).toEqual({ message: 'Verification code sent', email: 'new@user.com' });
    expect(res.body).not.toHaveProperty('token');
    expect(verificationCodes.get('new@user.com')).toMatch(/^\d{6}$/);
    const stored = await User.findOne({ login: 'newuser' }).select('+emailVerificationCodeHash');
    expect(stored.emailVerified).toBe(false);
    expect(stored.emailVerificationCodeHash).not.toBe(verificationCodes.get('new@user.com'));
    expect(res.headers.location).toBe(`/api/users/${stored._id}`);
  });

  test('requires an email address for registration', async () => {
    const res = await request(app).post('/api/users').send({
      login: 'noemail',
      password: 'password123',
      firstName: 'No',
      lastName: 'Email'
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('email is required');
  });

  test('requires an email address when creating a user model', async () => {
    const user = new User({ login: 'noemail', password: 'password123' });

    await expect(user.validate()).rejects.toMatchObject({
      errors: {
        email: expect.objectContaining({ kind: 'required' })
      }
    });
  });

  test('stores a hash, never the plain-text password', async () => {
    await register('hashme', 'plaintext');
    const stored = await User.findOne({ login: 'hashme' }).select('+password');
    expect(stored.password).not.toBe('plaintext');
    expect(stored.password).toMatch(/^\$2[aby]\$/); // bcrypt hash prefix
  });

  test('never returns the password', async () => {
    const { user } = await register();
    expect(user).not.toHaveProperty('password');
  });

  test('allows registration as a shelter', async () => {
    const res = await request(app)
      .post('/api/users')
      .send({
        login: 'shelter',
        password: 'pw',
        email: 'shelter@example.test',
        role: 'shelter',
        shelterName: 'Happy Tails Rescue'
      });

    expect(res.status).toBe(201);
    const stored = await User.findOne({ login: 'shelter' });
    expect(stored.shelterName).toBe('Happy Tails Rescue');
    expect(stored.firstName).toBe('');
    expect(stored.lastName).toBe('');
    const verified = await request(app)
      .post('/api/auth/verify-email')
      .send({
        email: 'shelter@example.test',
        code: verificationCodes.get('shelter@example.test')
      });
    expect(verified.body.user.role).toBe('shelter');
  });

  test('requires an adopter first and last name', async () => {
    const res = await request(app).post('/api/users').send({
      login: 'nameless-adopter',
      password: 'password123',
      email: 'adopter@example.test'
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('firstName and lastName');
  });

  test('requires a shelter name for shelter registration', async () => {
    const res = await request(app).post('/api/users').send({
      login: 'unnamed-shelter',
      password: 'password123',
      email: 'shelter@example.test',
      role: 'shelter'
    });

    expect(res.status).toBe(400);
    expect(res.body.error).toContain('shelterName');
  });

  test('rejects roles other than user or shelter', async () => {
    const res = await request(app)
      .post('/api/users')
      .send({ login: 'sneaky', password: 'pw', role: 'admin' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('role must be user or shelter');
  });

  test('returns 400 if the password is missing', async () => {
    const res = await request(app).post('/api/users').send({ login: 'nopass' });
    expect(res.status).toBe(400);
  });

  test('returns 409 if the login is taken', async () => {
    await register('taken');
    const res = await request(app).post('/api/users').send({
      login: 'taken',
      password: 'x',
      firstName: 'Another',
      lastName: 'User'
    });
    expect(res.status).toBe(409);
  });

  test('returns 409 if the email is already in use', async () => {
    await register('first');
    const res = await request(app).post('/api/users').send({
      login: 'second',
      password: 'password123',
      firstName: 'Second',
      lastName: 'User',
      email: 'first@example.test'
    });
    expect(res.status).toBe(409);
  });
});

describe('Login', () => {
  test('POST /api/auth/login returns a token and the user', async () => {
    await register('loginuser', 'correctpassword');

    const res = await request(app)
      .post('/api/auth/login')
      .send({ login: 'loginuser', password: 'correctpassword' });

    expect(res.status).toBe(200);
    expect(res.body.token).toBeTypeOf('string');
    expect(res.body.user.login).toBe('loginuser');
    expect(res.body.user).not.toHaveProperty('password');
  });

  test('returns 401 for a wrong password', async () => {
    await register('loginuser', 'correctpassword');

    const res = await request(app)
      .post('/api/auth/login')
      .send({ login: 'loginuser', password: 'wrongpassword' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid login or password');
  });

  test('does not allow login before email verification', async () => {
    await request(app).post('/api/users').send({
      login: 'unverified',
      password: 'correctpassword',
      firstName: 'Unverified',
      lastName: 'User',
      email: 'unverified@example.test'
    });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ login: 'unverified', password: 'correctpassword' });

    expect(res.status).toBe(403);
    expect(res.body.error).toContain('verify your email');
  });

  test('verifies a valid code and rejects an incorrect or reused code', async () => {
    const email = 'verify@example.test';
    await request(app).post('/api/users').send({
      login: 'verify',
      password: 'correctpassword',
      firstName: 'Verify',
      lastName: 'User',
      email
    });

    const code = verificationCodes.get(email);
    const invalidCode = code === '000000' ? '000001' : '000000';
    const invalid = await request(app)
      .post('/api/auth/verify-email')
      .send({ email, code: invalidCode });
    expect(invalid.status).toBe(400);

    const verified = await request(app)
      .post('/api/auth/verify-email')
      .send({ email, code });
    expect(verified.status).toBe(200);
    expect(verified.body.token).toBeTypeOf('string');
    expect(verified.body.user.login).toBe('verify');

    const reused = await request(app)
      .post('/api/auth/verify-email')
      .send({ email, code });
    expect(reused.status).toBe(400);
  });

  test('existing and admin accounts without verification data remain able to log in', async () => {
    const password = 'existingpassword';
    const hash = await require('bcryptjs').hash(password, 10);
    await User.collection.insertMany([
      { login: 'existing', password: hash, email: '' },
      { login: 'admin', password: hash, email: '', role: 'admin' }
    ]);

    for (const login of ['existing', 'admin']) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ login, password });
      expect(res.status).toBe(200);
      expect(res.body.token).toBeTypeOf('string');
    }
  });

  test('returns 401 for an unknown user', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ login: 'ghost', password: 'whatever' });
    expect(res.status).toBe(401);
  });

  test('is not fooled by a MongoDB operator in the body', async () => {
    await register('victim', 'secret');
    const res = await request(app)
      .post('/api/auth/login')
      .send({ login: { $ne: null }, password: 'secret' });
    expect(res.status).toBe(401);
  });
});

describe('Password reset', () => {
  test('sends a reset code without revealing whether an email belongs to an account', async () => {
    await register('reset-request', 'oldpassword');
    const requestBody = { email: 'reset-request@example.test' };
    const knownEmail = await request(app).post('/api/auth/forgot-password').send(requestBody);
    const unknownEmail = await request(app)
      .post('/api/auth/forgot-password')
      .send({ email: 'unknown@example.test' });

    expect(knownEmail.status).toBe(200);
    expect(knownEmail.body).toEqual(unknownEmail.body);
    expect(knownEmail.body.message).toContain('If an account exists');
    expect(passwordResetCodes.get(requestBody.email)).toMatch(/^\d{6}$/);

    const stored = await User.findOne({ email: requestBody.email }).select(
      '+passwordResetCodeHash +passwordResetExpiresAt +passwordResetAttempts'
    );
    expect(stored.passwordResetCodeHash).not.toBe(passwordResetCodes.get(requestBody.email));
    expect(stored.passwordResetExpiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(stored.passwordResetAttempts).toBe(0);
  });

  test('resets the password once with a valid code', async () => {
    await register('reset-valid', 'oldpassword');
    const email = 'reset-valid@example.test';
    await request(app).post('/api/auth/forgot-password').send({ email });
    const code = passwordResetCodes.get(email);

    const reset = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code, newPassword: 'newpassword123' });

    expect(reset.status).toBe(200);
    const login = await request(app)
      .post('/api/auth/login')
      .send({ login: 'reset-valid', password: 'newpassword123' });
    expect(login.status).toBe(200);

    const reused = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code, newPassword: 'anotherpassword' });
    expect(reused.status).toBe(400);
  });

  test('rejects invalid codes after the maximum number of attempts', async () => {
    await register('reset-invalid', 'oldpassword');
    const email = 'reset-invalid@example.test';
    await request(app).post('/api/auth/forgot-password').send({ email });
    const validCode = passwordResetCodes.get(email);
    const invalidCode = validCode === '000000' ? '000001' : '000000';

    for (let attempt = 0; attempt < emailVerification.MAX_CODE_ATTEMPTS; attempt += 1) {
      const invalid = await request(app)
        .post('/api/auth/reset-password')
        .send({ email, code: invalidCode, newPassword: 'newpassword123' });
      expect(invalid.status).toBe(400);
    }

    const stored = await User.findOne({ email }).select('+passwordResetAttempts');
    expect(stored.passwordResetAttempts).toBe(emailVerification.MAX_CODE_ATTEMPTS);

    const lockedOut = await request(app)
      .post('/api/auth/reset-password')
      .send({ email, code: validCode, newPassword: 'newpassword123' });
    expect(lockedOut.status).toBe(400);
  });
});

describe('Protected routes', () => {
  test('return 401 without a token', async () => {
    const { user } = await register();
    const res = await request(app).get(`/api/users/${user._id}/dogs`);
    expect(res.status).toBe(401);
  });

  test('return 401 with an invalid token', async () => {
    const { user } = await register();
    const res = await request(app)
      .get(`/api/users/${user._id}/dogs`)
      .set(auth('not-a-real-token'));
    expect(res.status).toBe(401);
  });

  test('GET /api/users/:userId returns your own account', async () => {
    const { token, user } = await register('me');
    const res = await request(app).get(`/api/users/${user._id}`).set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.login).toBe('me');
    expect(res.body).not.toHaveProperty('password');
  });

  test("GET /api/users/:userId returns 403 for someone else's account", async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const res = await request(app)
      .get(`/api/users/${bob.user._id}`)
      .set(auth(alice.token));
    expect(res.status).toBe(403);
  });
});

describe('Dogs', () => {
  test('stores dogs in the dogs collection', () => {
    expect(Dog.collection.name).toBe('dogs');
  });

  test('POST /api/users/:userId/dogs creates a dog with dog attributes', async () => {
    const { token, user } = await register('shelter', 'secret123', 'shelter');

    const res = await request(app)
      .post(`/api/users/${user._id}/dogs`)
      .set(auth(token))
      .send(sampleDog);

    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Rex');
    expect(res.body.breed).toBe('Labrador Retriever');
    expect(res.body.age).toBe(3);
    expect(res.body.gender).toBe('male');
    expect(res.body.size).toBe('large');
    expect(res.body.location).toBe('Orlando, FL');
    expect(new Date(res.body.intakeDate).toISOString()).toContain('2025-01-15');
    expect(res.body.price).toBe(250);
    expect(res.body.userId).toBe(user._id);
    expect(res.headers.location).toBe(`/api/dogs/${res.body._id}`);
  });

  test('requires a name and validates dog field types', async () => {
    const { token, user } = await register('shelter', 'secret123', 'shelter');
    const url = `/api/users/${user._id}/dogs`;

    const missingName = await request(app).post(url).set(auth(token)).send({ breed: 'Beagle' });
    const invalidAge = await request(app).post(url).set(auth(token)).send({ name: 'Pup', age: 'young' });
    const invalidGender = await request(app).post(url).set(auth(token)).send({ name: 'Pup', gender: 'other' });

    expect(missingName.status).toBe(400);
    expect(invalidAge.status).toBe(400);
    expect(invalidGender.status).toBe(400);
  });

  test('rejects a duplicate dog name for the same user', async () => {
    const { token, user } = await register('shelter', 'secret123', 'shelter');
    const url = `/api/users/${user._id}/dogs`;

    await request(app).post(url).set(auth(token)).send(sampleDog);
    const res = await request(app).post(url).set(auth(token)).send({ name: 'rex' });

    expect(res.status).toBe(409);
  });

  test("can't create a dog for another user", async () => {
    const alice = await register('alice');
    const bob = await register('bob');

    const res = await request(app)
      .post(`/api/users/${bob.user._id}/dogs`)
      .set(auth(alice.token))
      .send(sampleDog);

    expect(res.status).toBe(403);
  });

  test('regular users cannot add dogs to their own account', async () => {
    const { token, user } = await register();
    const res = await request(app)
      .post(`/api/users/${user._id}/dogs`)
      .set(auth(token))
      .send(sampleDog);

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('Only shelters can add dogs');
    expect(await Dog.countDocuments({ userId: user._id })).toBe(0);
  });

  test('shelter authorization uses the current database role', async () => {
    const { token, user } = await register('role-change');
    await User.updateOne({ _id: user._id }, { role: 'shelter' });

    const res = await request(app)
      .post(`/api/users/${user._id}/dogs`)
      .set(auth(token))
      .send(sampleDog);

    expect(res.status).toBe(201);
  });

  test('GET /api/users/:userId/dogs lists only your dogs', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    await Dog.create({ ...sampleDog, userId: alice.user._id });
    await Dog.create({ ...sampleDog, name: 'Bob Dog', userId: bob.user._id });

    const res = await request(app)
      .get(`/api/users/${alice.user._id}/dogs`)
      .set(auth(alice.token));

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Rex');
  });

  test('?search= filters the list', async () => {
    const { token, user } = await register();
    await Dog.create({ ...sampleDog, userId: user._id });
    await Dog.create({ ...sampleDog, name: 'Bella', breed: 'Beagle', userId: user._id });

    const res = await request(app)
      .get(`/api/users/${user._id}/dogs?search=Beagle`)
      .set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].name).toBe('Bella');
  });

  test('GET /api/dogs discovers available dogs across shelters with filters and pagination', async () => {
    const adopter = await register('catalog-user');
    const shelterOne = await register('catalog-shelter-one', 'secret123', 'shelter');
    const shelterTwo = await register('catalog-shelter-two', 'secret123', 'shelter');
    await Dog.create([
      { ...sampleDog, name: 'Rex', size: 'small', userId: shelterOne.user._id },
      {
        ...sampleDog,
        name: 'Bella',
        breed: 'Beagle',
        size: 'small',
        location: 'Tampa, FL',
        age: 2,
        userId: shelterTwo.user._id
      },
      { ...sampleDog, name: 'Adopted', status: 'adopted', size: 'small', userId: shelterTwo.user._id }
    ]);

    const firstPage = await request(app)
      .get('/api/dogs?size=small&minAge=1&maxAge=3&limit=1&page=1')
      .set(auth(adopter.token));
    const secondPage = await request(app)
      .get('/api/dogs?size=small&minAge=1&maxAge=3&limit=1&page=2')
      .set(auth(adopter.token));

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.total).toBe(2);
    expect(firstPage.body.pages).toBe(2);
    expect(firstPage.body.dogs).toHaveLength(1);
    expect(firstPage.body.dogs[0].status).toBe('available');
    expect(firstPage.body.dogs[0].shelterName).toBe('Test Shelter');
    expect(secondPage.body.dogs).toHaveLength(1);
    expect(secondPage.body.dogs[0]._id).not.toBe(firstPage.body.dogs[0]._id);

    const filtered = await request(app)
      .get('/api/dogs?breed=Beagle&location=Tampa&minAge=2')
      .set(auth(adopter.token));
    expect(filtered.body.total).toBe(1);
    expect(filtered.body.dogs[0].name).toBe('Bella');
  });

  test('favorites can be saved, listed, and removed per account', async () => {
    const adopter = await register('favorite-user');
    const otherAdopter = await register('other-favorite-user');
    const shelter = await register('favorite-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({ ...sampleDog, userId: shelter.user._id });

    const add = await request(app)
      .put(`/api/favorites/${dog._id}`)
      .set(auth(adopter.token));
    await request(app).put(`/api/favorites/${dog._id}`).set(auth(adopter.token));
    const list = await request(app).get('/api/favorites').set(auth(adopter.token));
    const savedCatalog = await request(app)
      .get('/api/dogs?favoritesOnly=true')
      .set(auth(adopter.token));
    const otherList = await request(app).get('/api/favorites').set(auth(otherAdopter.token));
    const remove = await request(app)
      .delete(`/api/favorites/${dog._id}`)
      .set(auth(adopter.token));
    const afterRemove = await request(app).get('/api/favorites').set(auth(adopter.token));

    expect(add.status).toBe(204);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].shelterName).toBe('Test Shelter');
    expect(savedCatalog.body.dogs).toHaveLength(1);
    expect(savedCatalog.body.dogs[0].isFavorite).toBe(true);
    expect(otherList.body).toHaveLength(0);
    expect(remove.status).toBe(204);
    expect(afterRemove.body).toHaveLength(0);
    expect(
      (await request(app).get('/api/dogs?favoritesOnly=true').set(auth(adopter.token))).body.total
    ).toBe(0);
  });

  test('shelters can upload and remove validated photos from their own listings', async () => {
    const shelter = await register('photo-shelter', 'secret123', 'shelter');
    const adopter = await register('photo-adopter');
    const dog = await Dog.create({ ...sampleDog, userId: shelter.user._id });
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC4sAAAAASUVORK5CYII=',
      'base64'
    );

    const forbidden = await request(app)
      .post(`/api/dogs/${dog._id}/photos`)
      .set(auth(adopter.token))
      .attach('photos', png, { filename: 'dog.png', contentType: 'image/png' });
    expect(forbidden.status).toBe(403);

    const invalid = await request(app)
      .post(`/api/dogs/${dog._id}/photos`)
      .set(auth(shelter.token))
      .attach('photos', Buffer.from('not an image'), {
        filename: 'dog.png',
        contentType: 'image/png'
      });
    expect(invalid.status).toBe(400);

    const uploaded = await request(app)
      .post(`/api/dogs/${dog._id}/photos`)
      .set(auth(shelter.token))
      .attach('photos', png, { filename: 'dog.png', contentType: 'image/png' });
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.photos).toHaveLength(1);

    const filename = uploaded.body.photos[0];
    const image = await request(app).get(`/uploads/${filename}`);
    expect(image.status).toBe(200);
    expect(image.headers['content-type']).toContain('image/png');

    const deleted = await request(app)
      .delete(`/api/dogs/${dog._id}/photos/${filename}`)
      .set(auth(shelter.token));
    expect(deleted.status).toBe(200);
    expect(deleted.body.photos).toHaveLength(0);
    expect((await request(app).get(`/uploads/${filename}`)).status).toBe(404);
  });

  test('GET /api/dogs/:id fetches one of your dogs', async () => {
    const { token, user } = await register();
    const dog = await Dog.create({ ...sampleDog, userId: user._id });

    const res = await request(app).get(`/api/dogs/${dog._id}`).set(auth(token));

    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Rex');
  });

  test('PATCH /api/dogs/:id updates only the fields sent', async () => {
    const { token, user } = await register();
    const dog = await Dog.create({ ...sampleDog, userId: user._id });

    const res = await request(app)
      .patch(`/api/dogs/${dog._id}`)
      .set(auth(token))
      .send({ price: 2 });

    expect(res.status).toBe(200);
    expect(res.body.price).toBe(2);
    expect(res.body.name).toBe('Rex');
  });

  test('PATCH ignores attempts to move a dog to another user', async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const dog = await Dog.create({ ...sampleDog, userId: alice.user._id });

    await request(app)
      .patch(`/api/dogs/${dog._id}`)
      .set(auth(alice.token))
      .send({ price: 5, userId: bob.user._id });

    const stored = await Dog.findById(dog._id);
    expect(stored.userId).toBe(alice.user._id);
  });

  test('DELETE /api/dogs/:id deletes a dog', async () => {
    const { token, user } = await register();
    const dog = await Dog.create({ ...sampleDog, userId: user._id });

    const res = await request(app).delete(`/api/dogs/${dog._id}`).set(auth(token));

    expect(res.status).toBe(204);
    expect(await Dog.findById(dog._id)).toBeNull();
  });

  test("returns 403 when changing or deleting someone else's dog", async () => {
    const alice = await register('alice');
    const bob = await register('bob');
    const dog = await Dog.create({ ...sampleDog, userId: alice.user._id });

    const patch = await request(app)
      .patch(`/api/dogs/${dog._id}`)
      .set(auth(bob.token))
      .send({ price: 1 });
    const del = await request(app).delete(`/api/dogs/${dog._id}`).set(auth(bob.token));

    expect(patch.status).toBe(403);
    expect(del.status).toBe(403);
    expect(await Dog.findById(dog._id)).not.toBeNull();
  });

  test('returns 404 for a dog that does not exist', async () => {
    const { token } = await register();
    const missingId = new mongoose.Types.ObjectId();
    const res = await request(app).get(`/api/dogs/${missingId}`).set(auth(token));
    expect(res.status).toBe(404);
  });

  test('returns 400 for a malformed id', async () => {
    const { token } = await register();
    const res = await request(app).get('/api/dogs/not-an-id').set(auth(token));
    expect(res.status).toBe(400);
  });
});

describe('Adoption inquiries and chat', () => {
  test('adopters and shelters can chat only within their own dog inquiries', async () => {
    const adopter = await register('inquiry-adopter');
    const otherAdopter = await register('other-inquiry-adopter');
    const shelter = await register('inquiry-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({ ...sampleDog, userId: shelter.user._id });

    const missingMessage = await request(app)
      .post(`/api/dogs/${dog._id}/inquiries`)
      .set(auth(adopter.token))
      .send({ message: '   ' });
    const started = await request(app)
      .post(`/api/dogs/${dog._id}/inquiries`)
      .set(auth(adopter.token))
      .send({ message: 'I would like to meet Rex.' });
    const forbiddenStart = await request(app)
      .post(`/api/dogs/${dog._id}/inquiries`)
      .set(auth(shelter.token))
      .send({ message: 'Shelter message' });

    expect(missingMessage.status).toBe(400);
    expect(started.status).toBe(201);
    expect(started.body.status).toBe('open');
    expect(forbiddenStart.status).toBe(403);

    const inquiryId = started.body.inquiryId;
    const adopterInbox = await request(app).get('/api/inquiries').set(auth(adopter.token));
    const shelterInbox = await request(app).get('/api/inquiries').set(auth(shelter.token));
    const otherInbox = await request(app).get('/api/inquiries').set(auth(otherAdopter.token));
    const hiddenMessages = await request(app)
      .get(`/api/inquiries/${inquiryId}/messages`)
      .set(auth(otherAdopter.token));

    expect(adopterInbox.body).toHaveLength(1);
    expect(adopterInbox.body[0].dogId.name).toBe('Rex');
    expect(shelterInbox.body).toHaveLength(1);
    expect(shelterInbox.body[0].adopterId.firstName).toBe('Test');
    expect(otherInbox.body).toHaveLength(0);
    expect(hiddenMessages.status).toBe(403);

    const adopterSocket = await connectAuthedSocket(adopter.token);
    const shelterSocket = await connectAuthedSocket(shelter.token);
    const outsiderSocket = await connectAuthedSocket(otherAdopter.token);
    const joinAdopter = await new Promise((resolve) => {
      adopterSocket.emit('inquiry:join', { inquiryId }, resolve);
    });
    const joinShelter = await new Promise((resolve) => {
      shelterSocket.emit('inquiry:join', { inquiryId }, resolve);
    });
    const forbiddenJoin = await new Promise((resolve) => {
      outsiderSocket.emit('inquiry:join', { inquiryId }, resolve);
    });

    expect(joinAdopter).toEqual({ ok: true });
    expect(joinShelter).toEqual({ ok: true });
    expect(forbiddenJoin.error).toBe('You cannot access this inquiry');

    const receivedMessage = new Promise((resolve) => {
      shelterSocket.once('inquiry:message', resolve);
    });
    const sentMessage = await new Promise((resolve) => {
      adopterSocket.emit(
        'inquiry:message:send',
        { inquiryId, body: 'When can I visit?' },
        resolve,
      );
    });

    expect(sentMessage.ok).toBe(true);
    expect(sentMessage.message.body).toBe('When can I visit?');
    expect(await receivedMessage).toMatchObject({
      inquiryId,
      senderId: adopter.user._id,
      body: 'When can I visit?'
    });

    const history = await request(app)
      .get(`/api/inquiries/${inquiryId}/messages`)
      .set(auth(adopter.token));
    expect(history.body.map((message) => message.body)).toEqual([
      'I would like to meet Rex.',
      'When can I visit?'
    ]);

    const closed = await request(app)
      .patch(`/api/inquiries/${inquiryId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'closed' });
    const adopterCannotClose = await request(app)
      .patch(`/api/inquiries/${inquiryId}/status`)
      .set(auth(adopter.token))
      .send({ status: 'open' });
    const rejectedMessage = await new Promise((resolve) => {
      adopterSocket.emit(
        'inquiry:message:send',
        { inquiryId, body: 'A message after closure' },
        resolve,
      );
    });
    const reopened = await request(app)
      .post(`/api/dogs/${dog._id}/inquiries`)
      .set(auth(adopter.token))
      .send({ message: 'I would still like to learn about Rex.' });

    expect(closed.status).toBe(200);
    expect(adopterCannotClose.status).toBe(403);
    expect(rejectedMessage.error).toBe('This inquiry is closed');
    expect(reopened.status).toBe(200);
    expect(reopened.body).toEqual({ inquiryId, status: 'open' });
    expect(await Inquiry.countDocuments()).toBe(1);
    expect(await Message.countDocuments({ inquiryId })).toBe(3);
  });

  test('only available dog listings can start an inquiry', async () => {
    const adopter = await register('unavailable-dog-adopter');
    const shelter = await register('unavailable-dog-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({
      ...sampleDog,
      status: 'adopted',
      userId: shelter.user._id
    });

    const response = await request(app)
      .post(`/api/dogs/${dog._id}/inquiries`)
      .set(auth(adopter.token))
      .send({ message: 'Is this dog available?' });

    expect(response.status).toBe(409);
    expect(await Inquiry.countDocuments()).toBe(0);
    expect(await Message.countDocuments()).toBe(0);
  });
});

describe('Dog purchase requests', () => {
  test('adopters can request dogs and shelters can accept or decline requests', async () => {
    const adopter = await register('purchase-adopter');
    const secondAdopter = await register('purchase-adopter-two');
    const shelter = await register('purchase-shelter', 'secret123', 'shelter');
    const otherShelter = await register('other-purchase-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({ ...sampleDog, userId: shelter.user._id });
    const requestUrl = `/api/dogs/${dog._id}/purchase-requests`;

    const created = await request(app).post(requestUrl).set(auth(adopter.token)).send({});
    const duplicate = await request(app).post(requestUrl).set(auth(adopter.token)).send({});
    const secondCreated = await request(app).post(requestUrl).set(auth(secondAdopter.token)).send({});
    const adopterCannotDecide = await request(app)
      .patch(`/api/purchase-requests/${created.body.requestId}/status`)
      .set(auth(adopter.token))
      .send({ status: 'accepted' });
    const otherShelterCannotDecide = await request(app)
      .patch(`/api/purchase-requests/${created.body.requestId}/status`)
      .set(auth(otherShelter.token))
      .send({ status: 'accepted' });
    const shelterInbox = await request(app)
      .get('/api/purchase-requests')
      .set(auth(shelter.token));

    expect(created.status).toBe(201);
    expect(duplicate.status).toBe(409);
    expect(secondCreated.status).toBe(201);
    expect(adopterCannotDecide.status).toBe(403);
    expect(otherShelterCannotDecide.status).toBe(403);
    expect(shelterInbox.body).toHaveLength(2);
    expect(shelterInbox.body[0].dogId.name).toBe('Rex');
    expect(shelterInbox.body[0].adopterId.firstName).toBe('Test');

    const declined = await request(app)
      .patch(`/api/purchase-requests/${created.body.requestId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'declined' });
    const afterDecline = await Dog.findById(dog._id);
    const resubmitted = await request(app).post(requestUrl).set(auth(adopter.token)).send({});
    const accepted = await request(app)
      .patch(`/api/purchase-requests/${secondCreated.body.requestId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'accepted' });
    const adopterCannotComplete = await request(app)
      .patch(`/api/purchase-requests/${secondCreated.body.requestId}/status`)
      .set(auth(secondAdopter.token))
      .send({ status: 'completed' });
    const completed = await request(app)
      .patch(`/api/purchase-requests/${secondCreated.body.requestId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'completed' });
    const finalDog = await Dog.findById(dog._id);
    const adopterRequests = await request(app)
      .get('/api/purchase-requests')
      .set(auth(adopter.token));
    const secondAdopterRequests = await request(app)
      .get('/api/purchase-requests')
      .set(auth(secondAdopter.token));

    expect(declined.status).toBe(200);
    expect(afterDecline.status).toBe('available');
    expect(resubmitted.status).toBe(200);
    expect(resubmitted.body.requestId).toBe(created.body.requestId);
    expect(accepted.status).toBe(200);
    expect(accepted.body.dogStatus).toBe('pending');
    expect(adopterCannotComplete.status).toBe(403);
    expect(completed.status).toBe(200);
    expect(completed.body.status).toBe('completed');
    expect(completed.body.dogStatus).toBe('adopted');
    expect(finalDog.status).toBe('adopted');
    expect(adopterRequests.body[0].status).toBe('declined');
    expect(secondAdopterRequests.body[0].status).toBe('completed');
  });

  test('only adopters can request available dogs', async () => {
    const adopter = await register('unavailable-purchase-adopter');
    const shelter = await register('unavailable-purchase-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({
      ...sampleDog,
      status: 'pending',
      userId: shelter.user._id
    });

    const unavailable = await request(app)
      .post(`/api/dogs/${dog._id}/purchase-requests`)
      .set(auth(adopter.token))
      .send({});
    const shelterCannotRequest = await request(app)
      .post(`/api/dogs/${dog._id}/purchase-requests`)
      .set(auth(shelter.token))
      .send({});

    expect(unavailable.status).toBe(409);
    expect(shelterCannotRequest.status).toBe(403);
    expect(await PurchaseRequest.countDocuments()).toBe(0);
  });

  test('notifies shelter of new requests and adopters of decisions over Socket.IO', async () => {
    const adopter = await register('purchase-notification-adopter');
    const shelter = await register('purchase-notification-shelter', 'secret123', 'shelter');
    const dog = await Dog.create({ ...sampleDog, userId: shelter.user._id });
    const shelterSocket = await connectAuthedSocket(shelter.token);
    const requestNotification = new Promise((resolve) => {
      shelterSocket.once('purchase-request:created', resolve);
    });

    const created = await request(app)
      .post(`/api/dogs/${dog._id}/purchase-requests`)
      .set(auth(adopter.token))
      .send({});
    const notifiedShelter = await requestNotification;
    const adopterSocket = await connectAuthedSocket(adopter.token);
    const decisionNotification = new Promise((resolve) => {
      adopterSocket.once('purchase-request:updated', resolve);
    });
    const accepted = await request(app)
      .patch(`/api/purchase-requests/${created.body.requestId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'accepted' });
    const completionNotification = new Promise((resolve) => {
      adopterSocket.once('purchase-request:updated', resolve);
    });
    const completed = await request(app)
      .patch(`/api/purchase-requests/${created.body.requestId}/status`)
      .set(auth(shelter.token))
      .send({ status: 'completed' });

    expect(created.status).toBe(201);
    expect(notifiedShelter).toMatchObject({
      requestId: created.body.requestId,
      dogId: String(dog._id),
      dogName: dog.name,
      status: 'pending'
    });
    expect(accepted.status).toBe(200);
    expect(await decisionNotification).toMatchObject({
      requestId: created.body.requestId,
      status: 'accepted'
    });
    expect(completed.status).toBe(200);
    expect(await completionNotification).toMatchObject({
      requestId: created.body.requestId,
      dogId: String(dog._id),
      status: 'completed'
    });
  });
});
