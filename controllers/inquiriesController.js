const { Dog, Inquiry, Message, User } = require('../models');

const MAX_MESSAGE_LENGTH = 2000;

const serializeMessage = (message) => ({
  _id: String(message._id),
  inquiryId: String(message.inquiryId),
  senderId: String(message.senderId),
  body: message.body,
  createdAt: message.createdAt
});

const userRoom = (userId) => `user:${userId}`;
const inquiryRoom = (inquiryId) => `inquiry:${inquiryId}`;

const findParticipantInquiry = async (inquiryId, userId) => {
  const inquiry = await Inquiry.findById(inquiryId);
  if (!inquiry) return { error: 'Inquiry not found', status: 404 };
  if (![String(inquiry.adopterId), String(inquiry.shelterId)].includes(String(userId))) {
    return { error: 'You cannot access this inquiry', status: 403 };
  }
  return { inquiry };
};

const emitInquiryEvent = (req, inquiry, event, payload) => {
  const io = req.app.get('io');
  if (!io) return;
  io.to(userRoom(inquiry.adopterId)).emit(event, payload);
  io.to(userRoom(inquiry.shelterId)).emit(event, payload);
};

exports.createInquiry = async (req, res, next) => {
  try {
    const body = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!body || body.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: 'message is required and must be at most 2000 characters' });
    }

    const dog = await Dog.findById(req.params.id).select('name userId status').lean();
    if (!dog) return res.status(404).json({ error: 'Dog not found' });
    if (dog.status !== 'available') {
      return res.status(409).json({ error: 'You can only contact shelters about available dogs' });
    }

    const shelterId = dog.userId;
    const shelter = await User.findById(shelterId).select('role').lean();
    if (!shelter || shelter.role !== 'shelter') {
      return res.status(409).json({ error: 'This listing is not owned by an active shelter' });
    }

    let inquiry = await Inquiry.findOne({ dogId: dog._id, adopterId: req.userId });
    let created = false;
    if (!inquiry) {
      try {
        inquiry = await Inquiry.create({
          dogId: dog._id,
          adopterId: req.userId,
          shelterId,
          status: 'open'
        });
        created = true;
      } catch (err) {
        if (err.code !== 11000) throw err;
        inquiry = await Inquiry.findOne({ dogId: dog._id, adopterId: req.userId });
        if (!inquiry) throw err;
      }
    }

    if (String(inquiry.shelterId) !== String(shelterId)) {
      return res.status(409).json({ error: 'The listing owner has changed for this inquiry' });
    }
    inquiry.status = 'open';
    const message = await Message.create({
      inquiryId: inquiry._id,
      senderId: req.userId,
      body
    });
    inquiry.lastMessageAt = message.createdAt;
    await inquiry.save();

    const response = { inquiryId: String(inquiry._id), status: inquiry.status };
    emitInquiryEvent(req, inquiry, created ? 'inquiry:created' : 'inquiry:updated', response);
    if (!created) {
      req.app.get('io')?.to(inquiryRoom(inquiry._id)).emit('inquiry:message', serializeMessage(message));
    }

    res.status(created ? 201 : 200).json(response);
  } catch (err) {
    next(err);
  }
};

exports.listInquiries = async (req, res, next) => {
  try {
    const user = await User.findById(req.userId).select('role').lean();
    if (!user) return res.status(401).json({ error: 'Invalid user session' });

    const query = user.role === 'shelter'
      ? { shelterId: req.userId }
      : { adopterId: req.userId };
    const inquiries = await Inquiry.find(query)
      .sort({ lastMessageAt: -1, _id: -1 })
      .populate('dogId', 'name breed photos status')
      .populate('adopterId', 'firstName lastName')
      .populate('shelterId', 'shelterName')
      .lean();

    res.status(200).json(inquiries);
  } catch (err) {
    next(err);
  }
};

exports.getMessages = async (req, res, next) => {
  try {
    const result = await findParticipantInquiry(req.params.id, req.userId);
    if (result.error) return res.status(result.status).json({ error: result.error });

    const messages = await Message.find({ inquiryId: result.inquiry._id })
      .sort({ createdAt: 1, _id: 1 })
      .lean();
    res.status(200).json(messages);
  } catch (err) {
    next(err);
  }
};

exports.updateStatus = async (req, res, next) => {
  try {
    if (!['open', 'closed'].includes(req.body?.status)) {
      return res.status(400).json({ error: 'status must be open or closed' });
    }

    const inquiry = await Inquiry.findById(req.params.id);
    if (!inquiry) return res.status(404).json({ error: 'Inquiry not found' });
    if (String(inquiry.shelterId) !== String(req.userId)) {
      return res.status(403).json({ error: 'Only the listing shelter can update inquiry status' });
    }

    inquiry.status = req.body.status;
    await inquiry.save();
    const response = { inquiryId: String(inquiry._id), status: inquiry.status };
    emitInquiryEvent(req, inquiry, 'inquiry:updated', response);
    res.status(200).json(response);
  } catch (err) {
    next(err);
  }
};

exports.findParticipantInquiry = findParticipantInquiry;
exports.serializeMessage = serializeMessage;
exports.userRoom = userRoom;
exports.inquiryRoom = inquiryRoom;
exports.MAX_MESSAGE_LENGTH = MAX_MESSAGE_LENGTH;
