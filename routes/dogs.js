const express = require('express');
const dogs = require('../controllers/dogsController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Runs before any route below that contains :id
router.param('id', validateObjectId);

// Every dog route needs a logged-in user
router.use(requireAuth);

// Listing and creating dogs happen under their owner, at /api/users/:userId/dogs.
// Once a dog exists it has its own identity, so single-dog operations use
// the shorter URL below (a pattern called "shallow nesting").
// GET    /api/dogs/:id - Fetch one dog
// PATCH  /api/dogs/:id - Partially update a dog
// DELETE /api/dogs/:id - Delete a dog
router
  .route('/:id')
  .get(dogs.getDog)
  .patch(dogs.updateDog)
  .delete(dogs.deleteDog);

module.exports = router;
