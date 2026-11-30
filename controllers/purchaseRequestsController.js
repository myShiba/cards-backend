const { Dog, PurchaseRequest, User } = require('../models');

const userRoom = (userId) => `user:${userId}`;

const emitRequestEvent = (req, purchaseRequest, event, dogName) => {
  const io = req.app.get('io');
  if (!io) return;
  const payload = {
    requestId: String(purchaseRequest._id),
    dogId: String(purchaseRequest.dogId),
    dogName,
    status: purchaseRequest.status
  };
  io.to(userRoom(purchaseRequest.adopterId)).emit(event, payload);
  io.to(userRoom(purchaseRequest.shelterId)).emit(event, payload);
};

exports.createRequest = async (req, res, next) => {
  try {
    const adopter = await User.findById(req.userId).select('role').lean();
    if (!adopter) return res.status(401).json({ error: 'Invalid user session' });
    if (adopter.role !== 'user') {
      return res.status(403).json({ error: 'Only adopter accounts can request a dog' });
    }

    const dog = await Dog.findById(req.params.id).select('name userId status').lean();
    if (!dog) return res.status(404).json({ error: 'Dog not found' });
    if (dog.status !== 'available') {
      return res.status(409).json({ error: 'Only available dogs can receive purchase requests' });
    }

    const shelter = await User.findById(dog.userId).select('role').lean();
    if (!shelter || shelter.role !== 'shelter') {
      return res.status(409).json({ error: 'This listing is not owned by an active shelter' });
    }

    let purchaseRequest = await PurchaseRequest.findOne({
      dogId: dog._id,
      adopterId: req.userId
    });
    let created = false;
    if (!purchaseRequest) {
      try {
        purchaseRequest = await PurchaseRequest.create({
          dogId: dog._id,
          adopterId: req.userId,
          shelterId: dog.userId,
          status: 'pending'
        });
        created = true;
      } catch (err) {
        if (err.code !== 11000) throw err;
        purchaseRequest = await PurchaseRequest.findOne({
          dogId: dog._id,
          adopterId: req.userId
        });
        if (!purchaseRequest) throw err;
        if (purchaseRequest.status === 'pending') {
          return res.status(409).json({ error: 'You already have a pending request for this dog' });
        }
        if (purchaseRequest.status === 'accepted') {
          return res.status(409).json({ error: 'Your request for this dog has already been accepted' });
        }
        purchaseRequest.status = 'pending';
        await purchaseRequest.save();
      }
    } else {
      if (String(purchaseRequest.shelterId) !== String(dog.userId)) {
        return res.status(409).json({ error: 'The listing owner has changed for this request' });
      }
      if (purchaseRequest.status === 'pending') {
        return res.status(409).json({ error: 'You already have a pending request for this dog' });
      }
      if (purchaseRequest.status === 'accepted') {
        return res.status(409).json({ error: 'Your request for this dog has already been accepted' });
      }
      purchaseRequest.status = 'pending';
      await purchaseRequest.save();
    }

    emitRequestEvent(req, purchaseRequest, created ? 'purchase-request:created' : 'purchase-request:updated', dog.name);
    res.status(created ? 201 : 200).json({
      requestId: String(purchaseRequest._id),
      status: purchaseRequest.status
    });
  } catch (err) {
    next(err);
  }
};

exports.listRequests = async (req, res, next) => {
  try {
    const user = await User.findById(req.userId).select('role').lean();
    if (!user) return res.status(401).json({ error: 'Invalid user session' });

    const query = user.role === 'shelter'
      ? { shelterId: req.userId }
      : { adopterId: req.userId };
    const purchaseRequests = await PurchaseRequest.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .populate('dogId', 'name breed photos status price')
      .populate('adopterId', 'firstName lastName')
      .populate('shelterId', 'shelterName')
      .lean();
    res.status(200).json(purchaseRequests);
  } catch (err) {
    next(err);
  }
};

exports.updateRequestStatus = async (req, res, next) => {
  try {
    const { status } = req.body ?? {};
    if (!['accepted', 'declined', 'completed'].includes(status)) {
      return res.status(400).json({ error: 'status must be accepted, declined, or completed' });
    }

    const purchaseRequest = await PurchaseRequest.findById(req.params.id);
    if (!purchaseRequest) return res.status(404).json({ error: 'Purchase request not found' });
    if (String(purchaseRequest.shelterId) !== String(req.userId)) {
      return res.status(403).json({ error: 'Only the listing shelter can decide this request' });
    }
    if (status === 'completed') {
      if (purchaseRequest.status !== 'accepted') {
        return res.status(409).json({ error: 'Only accepted requests can be completed' });
      }

      const adoptedDog = await Dog.findOneAndUpdate(
        {
          _id: purchaseRequest.dogId,
          userId: req.userId,
          status: 'pending'
        },
        { $set: { status: 'adopted' } },
        { returnDocument: 'after' }
      );
      if (!adoptedDog) {
        return res.status(409).json({ error: 'This dog is no longer reserved for this request' });
      }

      const completedRequest = await PurchaseRequest.findOneAndUpdate(
        { _id: purchaseRequest._id, status: 'accepted' },
        { $set: { status: 'completed' } },
        { returnDocument: 'after' }
      );
      if (!completedRequest) {
        await Dog.updateOne(
          { _id: adoptedDog._id, userId: req.userId, status: 'adopted' },
          { $set: { status: 'pending' } }
        );
        return res.status(409).json({ error: 'This request has already been completed' });
      }

      emitRequestEvent(req, completedRequest, 'purchase-request:updated', adoptedDog.name);
      return res.status(200).json({
        requestId: String(completedRequest._id),
        status: completedRequest.status,
        dogStatus: adoptedDog.status
      });
    }

    if (purchaseRequest.status !== 'pending') {
      return res.status(409).json({ error: 'This request has already been decided' });
    }

    const dog = await Dog.findOne({
      _id: purchaseRequest.dogId,
      userId: req.userId
    }).select('name status');
    if (!dog) return res.status(404).json({ error: 'Dog listing not found' });

    if (status === 'accepted') {
      if (dog.status !== 'available') {
        return res.status(409).json({ error: 'This dog is no longer available' });
      }

      const reservedDog = await Dog.findOneAndUpdate(
        { _id: dog._id, userId: req.userId, status: 'available' },
        { $set: { status: 'pending' } },
        { returnDocument: 'after' }
      );
      if (!reservedDog) {
        return res.status(409).json({ error: 'This dog is no longer available' });
      }

      const acceptedRequest = await PurchaseRequest.findOneAndUpdate(
        { _id: purchaseRequest._id, status: 'pending' },
        { $set: { status: 'accepted' } },
        { returnDocument: 'after' }
      );
      if (!acceptedRequest) {
        await Dog.updateOne(
          { _id: dog._id, userId: req.userId, status: 'pending' },
          { $set: { status: 'available' } }
        );
        return res.status(409).json({ error: 'This request has already been decided' });
      }

      const otherPendingRequests = await PurchaseRequest.find({
        dogId: dog._id,
        _id: { $ne: acceptedRequest._id },
        status: 'pending'
      });
      await PurchaseRequest.updateMany(
        { dogId: dog._id, _id: { $ne: acceptedRequest._id }, status: 'pending' },
        { $set: { status: 'declined' } }
      );
      for (const otherRequest of otherPendingRequests) {
        otherRequest.status = 'declined';
        emitRequestEvent(req, otherRequest, 'purchase-request:updated', dog.name);
      }
      emitRequestEvent(req, acceptedRequest, 'purchase-request:updated', dog.name);
      return res.status(200).json({
        requestId: String(acceptedRequest._id),
        status: acceptedRequest.status,
        dogStatus: reservedDog.status
      });
    }

    const declinedRequest = await PurchaseRequest.findOneAndUpdate(
      { _id: purchaseRequest._id, status: 'pending' },
      { $set: { status: 'declined' } },
      { returnDocument: 'after' }
    );
    if (!declinedRequest) {
      return res.status(409).json({ error: 'This request has already been decided' });
    }
    emitRequestEvent(req, declinedRequest, 'purchase-request:updated', dog.name);
    res.status(200).json({
      requestId: String(declinedRequest._id),
      status: declinedRequest.status,
      dogStatus: dog.status
    });
  } catch (err) {
    next(err);
  }
};
