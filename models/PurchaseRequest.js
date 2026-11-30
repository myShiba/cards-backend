const mongoose = require('mongoose');

const purchaseRequestSchema = new mongoose.Schema(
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
      enum: ['pending', 'accepted', 'declined', 'completed'],
      default: 'pending'
    }
  },
  {
    collection: 'purchase_requests',
    timestamps: true,
    versionKey: false
  }
);

purchaseRequestSchema.index({ dogId: 1, adopterId: 1 }, { unique: true });
purchaseRequestSchema.index({ adopterId: 1, createdAt: -1 });
purchaseRequestSchema.index({ shelterId: 1, createdAt: -1 });

module.exports = mongoose.model('PurchaseRequest', purchaseRequestSchema);
