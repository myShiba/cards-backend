const express = require('express');
const favorites = require('../controllers/favoritesController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.param('id', validateObjectId);
router.use(requireAuth);

router.get('/', favorites.listFavorites);
router.put('/:id', favorites.addFavorite);
router.delete('/:id', favorites.removeFavorite);

module.exports = router;
