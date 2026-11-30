const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    inquiryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Inquiry',
      required: true
    },
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    body: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 2000
    }
  },
  {
    collection: 'messages',
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false
  }
);

messageSchema.index({ inquiryId: 1, createdAt: 1, _id: 1 });

module.exports = mongoose.model('Message', messageSchema);
