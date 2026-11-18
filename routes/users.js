const express = require('express');
const users = require('../controllers/usersController');
const dogs = require('../controllers/dogsController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth, requireSelf, requireShelter } = require('../middleware/auth');

const router = express.Router();

// Runs before any route below that contains :userId
router.param('userId', validateObjectId);

// POST /api/users - Register a new user (open to everyone)
router.post('/', users.createUser);

// Everything below needs a logged-in user, and only their own account
// GET /api/users/:userId - Fetch one user
router.get('/:userId', requireAuth, requireSelf, users.getUser);

// Dogs belong to a user (1:many), so the collection is nested under its owner
// GET  /api/users/:userId/dogs?search=  - List (and optionally search) a user's dogs
// POST /api/users/:userId/dogs          - Create a dog owned by this user
router
  .route('/:userId/dogs')
  .all(requireAuth, requireSelf)
  .get(dogs.listDogs)
  .post(requireShelter, dogs.createDog);

module.exports = router;
