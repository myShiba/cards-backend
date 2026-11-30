const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { JWT_SECRET } = require('../config/auth');
const { User, Inquiry, Message } = require('../models');
const {
  findParticipantInquiry,
  serializeMessage,
  userRoom,
  inquiryRoom,
  MAX_MESSAGE_LENGTH
} = require('../controllers/inquiriesController');

const attachSocketServer = (httpServer, app) => {
  const io = new Server(httpServer, {
    cors: { origin: true }
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== 'string' || !token) {
        return next(new Error('Authentication required'));
      }

      const payload = jwt.verify(token, JWT_SECRET);
      const user = await User.findById(payload.sub).select('_id').lean();
      if (!user) return next(new Error('Invalid user session'));

      socket.data.userId = String(user._id);
      next();
    } catch (err) {
      if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
        return next(new Error('Invalid or expired token'));
      }
      next(err);
    }
  });

  io.on('connection', (socket) => {
    socket.join(userRoom(socket.data.userId));

    socket.on('inquiry:join', async (payload = {}, acknowledge = () => {}) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {};
      try {
        const inquiryId = payload.inquiryId;
        if (!mongoose.isValidObjectId(inquiryId)) {
          return ack({ error: 'Invalid inquiry id' });
        }
        const result = await findParticipantInquiry(inquiryId, socket.data.userId);
        if (result.error) return ack({ error: result.error });
        socket.join(inquiryRoom(result.inquiry._id));
        ack({ ok: true });
      } catch (err) {
        console.error(err);
        ack({ error: 'Could not join this inquiry' });
      }
    });

    socket.on('inquiry:leave', (payload = {}) => {
      if (mongoose.isValidObjectId(payload.inquiryId)) {
        socket.leave(inquiryRoom(payload.inquiryId));
      }
    });

    socket.on('inquiry:message:send', async (payload = {}, acknowledge = () => {}) => {
      const ack = typeof acknowledge === 'function' ? acknowledge : () => {};
      try {
        const inquiryId = payload.inquiryId;
        const body = typeof payload.body === 'string' ? payload.body.trim() : '';
        if (!mongoose.isValidObjectId(inquiryId)) {
          return ack({ error: 'Invalid inquiry id' });
        }
        if (!body || body.length > MAX_MESSAGE_LENGTH) {
          return ack({ error: 'Message must be between 1 and 2000 characters' });
        }

        const result = await findParticipantInquiry(inquiryId, socket.data.userId);
        if (result.error) return ack({ error: result.error });
        const inquiry = result.inquiry;
        if (inquiry.status !== 'open') {
          return ack({ error: 'This inquiry is closed' });
        }

        const message = await Message.create({
          inquiryId: inquiry._id,
          senderId: socket.data.userId,
          body
        });
        inquiry.lastMessageAt = message.createdAt;
        await inquiry.save();

        const serialized = serializeMessage(message);
        socket.to(inquiryRoom(inquiry._id)).emit('inquiry:message', serialized);
        const otherUserId = String(inquiry.adopterId) === socket.data.userId
          ? inquiry.shelterId
          : inquiry.adopterId;
        io.to(userRoom(otherUserId)).emit('inquiry:updated', {
          inquiryId: String(inquiry._id),
          status: inquiry.status
        });
        ack({ ok: true, message: serialized });
      } catch (err) {
        console.error(err);
        ack({ error: 'Could not send message' });
      }
    });
  });

  app.set('io', io);
  return io;
};

module.exports = attachSocketServer;
