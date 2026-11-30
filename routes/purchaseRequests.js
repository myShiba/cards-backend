const express = require('express');
const purchaseRequests = require('../controllers/purchaseRequestsController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.param('id', validateObjectId);
router.use(requireAuth);

router.get('/', purchaseRequests.listRequests);
router.patch('/:id/status', purchaseRequests.updateRequestStatus);

module.exports = router;
