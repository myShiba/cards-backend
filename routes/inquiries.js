const express = require('express');
const inquiries = require('../controllers/inquiriesController');
const validateObjectId = require('../middleware/validateObjectId');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

router.param('id', validateObjectId);
router.use(requireAuth);

router.get('/', inquiries.listInquiries);
router.get('/:id/messages', inquiries.getMessages);
router.patch('/:id/status', inquiries.updateStatus);

module.exports = router;
