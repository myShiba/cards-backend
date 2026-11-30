const mongoose = require('mongoose');

const inquirySchema = new mongoose.Schema(
  {
    dogId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Dog',
      required: true
    },
    adopterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    shelterId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    status: {
      type: String,
      enum: ['open', 'closed'],
      default: 'open'
    },
    lastMessageAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    collection: 'inquiries',
    timestamps: true,
    versionKey: false
  }
);

inquirySchema.index({ dogId: 1, adopterId: 1 }, { unique: true });
inquirySchema.index({ adopterId: 1, lastMessageAt: -1 });
inquirySchema.index({ shelterId: 1, lastMessageAt: -1 });

module.exports = mongoose.model('Inquiry', inquirySchema);
