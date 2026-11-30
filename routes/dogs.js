const express = require('express');
const dogs = require('../controllers/dogsController');
const inquiries = require('../controllers/inquiriesController');
const purchaseRequests = require('../controllers/purchaseRequestsController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth, requireAdopter } = require('../middleware/auth');
const uploadDogPhotos = require('../middleware/uploadDogPhotos');

const router = express.Router();

// Runs before any route below that contains :id
router.param('id', validateObjectId);

// Every dog route needs a logged-in user
router.use(requireAuth);

router.get('/', dogs.discoverDogs);
router.post('/:id/inquiries', requireAdopter, inquiries.createInquiry);
router.post('/:id/purchase-requests', requireAdopter, purchaseRequests.createRequest);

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

router.post('/:id/photos', uploadDogPhotos, dogs.uploadPhotos);
router.delete('/:id/photos/:filename', dogs.deletePhoto);

module.exports = router;
