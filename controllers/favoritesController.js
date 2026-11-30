const { Dog, User } = require('../models');
const { addShelterNames } = require('../services/dogListings');

exports.listFavorites = async (req, res, next) => {
  try {
    const user = await User.findById(req.userId).select('+favoriteDogIds').lean();
    if (!user) return res.status(401).json({ error: 'Invalid user session' });

    const dogs = await Dog.find({ _id: { $in: user.favoriteDogIds ?? [] } }).lean();
    const dogsById = new Map((await addShelterNames(dogs)).map((dog) => [String(dog._id), dog]));
    const orderedFavorites = (user.favoriteDogIds ?? [])
      .map((id) => dogsById.get(String(id)))
      .filter(Boolean);

    res.status(200).json(orderedFavorites);
  } catch (err) {
    next(err);
  }
};

exports.addFavorite = async (req, res, next) => {
  try {
    if (!(await Dog.exists({ _id: req.params.id }))) {
      return res.status(404).json({ error: 'Dog not found' });
    }
    const user = await User.findByIdAndUpdate(
      req.userId,
      { $addToSet: { favoriteDogIds: req.params.id } },
      { returnDocument: 'after' }
    ).select('_id');
    if (!user) return res.status(401).json({ error: 'Invalid user session' });

    res.status(204).end();
  } catch (err) {
    next(err);
  }
};

exports.removeFavorite = async (req, res, next) => {
  try {
    const user = await User.findByIdAndUpdate(
      req.userId,
      { $pull: { favoriteDogIds: req.params.id } },
      { returnDocument: 'after' }
    ).select('_id');
    if (!user) return res.status(401).json({ error: 'Invalid user session' });

    res.status(204).end();
  } catch (err) {
    next(err);
  }
};
