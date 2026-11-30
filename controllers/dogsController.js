const { Dog, User } = require('../models');
const dogPhotos = require('../services/dogPhotos');
const { addShelterNames } = require('../services/dogListings');

// --- Helpers --------------------------------------------------------------

const escapeRegex = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildDogQuery = ({ search, userId }) => {
  const query = { userId };

  if (search) {
    const pattern = { $regex: escapeRegex(search), $options: 'i' };
    const searchNum = Number(search);

    query.$or = [
      { name: pattern },
      { breed: pattern },
      { gender: pattern },
      { size: pattern },
      { location: pattern },
      { description: pattern },
      ...(Number.isNaN(searchNum) ? [] : [{ age: searchNum }, { price: searchNum }])
    ];
  }

  return query;
};

const pickDogFields = (body = {}) => {
  const fields = {};
  for (const field of ['name', 'breed', 'gender', 'size', 'location', 'description', 'status']) {
    if (body[field] !== undefined) fields[field] = String(body[field]).trim();
  }
  if (body.age !== undefined) fields.age = Number(body.age);
  if (body.price !== undefined) fields.price = Number(body.price);
  if (body.intakeDate !== undefined) fields.intakeDate = new Date(body.intakeDate);
  return fields;
};

const validateDogFields = (fields, res) => {
  if (['age', 'price'].some((field) => Number.isNaN(fields[field]))) {
    res.status(400).json({ error: 'age and price must be numbers' });
    return false;
  }
  if (fields.intakeDate && Number.isNaN(fields.intakeDate.getTime())) {
    res.status(400).json({ error: 'intakeDate must be a valid date' });
    return false;
  }
  return true;
};

const loadOwnedDog = async (req, res) => {
  const dog = await Dog.findById(req.params.id);

  if (!dog) {
    res.status(404).json({ error: 'Dog not found' });
    return null;
  }
  if (dog.userId !== req.userId) {
    res.status(403).json({ error: 'You can only access your own dogs' });
    return null;
  }
  return dog;
};

const parseNumberFilter = (value, label, res) => {
  if (value === undefined) return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    res.status(400).json({ error: `${label} must be a non-negative number` });
    return false;
  }
  return number;
};

// --- Handlers -------------------------------------------------------------

// GET /api/dogs?search=&breed=&location=&size=&minAge=&maxAge=&page=&limit=
exports.discoverDogs = async (req, res, next) => {
  try {
    const page = req.query.page === undefined ? 1 : Number(req.query.page);
    const limit = req.query.limit === undefined ? 12 : Number(req.query.limit);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return res.status(400).json({ error: 'page must be positive and limit must be between 1 and 50' });
    }

    const minAge = parseNumberFilter(req.query.minAge, 'minAge', res);
    if (minAge === false) return;
    const maxAge = parseNumberFilter(req.query.maxAge, 'maxAge', res);
    if (maxAge === false) return;
    if (minAge !== null && maxAge !== null && minAge > maxAge) {
      return res.status(400).json({ error: 'minAge cannot be greater than maxAge' });
    }

    const query = { status: 'available' };
    const search = (req.query.search ?? '').toString().trim();
    if (search) {
      const pattern = { $regex: escapeRegex(search), $options: 'i' };
      const searchNum = Number(search);
      query.$or = [
        { name: pattern },
        { breed: pattern },
        { location: pattern },
        { description: pattern },
        ...(Number.isNaN(searchNum) ? [] : [{ age: searchNum }])
      ];
    }

    for (const field of ['breed', 'location']) {
      const value = (req.query[field] ?? '').toString().trim();
      if (value) query[field] = { $regex: escapeRegex(value), $options: 'i' };
    }

    if (req.query.size) {
      const size = req.query.size.toString().toLowerCase();
      if (!['small', 'medium', 'large', 'extra-large'].includes(size)) {
        return res.status(400).json({ error: 'size must be small, medium, large, or extra-large' });
      }
      query.size = size;
    }

    if (minAge !== null || maxAge !== null) {
      query.age = {};
      if (minAge !== null) query.age.$gte = minAge;
      if (maxAge !== null) query.age.$lte = maxAge;
    }

    const favoritesOnly = req.query.favoritesOnly === 'true';
    const currentUser = await User.findById(req.userId).select('+favoriteDogIds').lean();
    if (!currentUser) return res.status(401).json({ error: 'Invalid user session' });

    if (favoritesOnly) {
      delete query.status;
      query._id = { $in: currentUser.favoriteDogIds ?? [] };
    }

    const total = await Dog.countDocuments(query);
    const dogs = await Dog.find(query)
      .sort({ _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    const favorites = new Set((currentUser.favoriteDogIds ?? []).map(String));
    const withShelterNames = await addShelterNames(dogs);
    const results = withShelterNames.map((dog) => ({
      ...dog,
      isFavorite: favorites.has(String(dog._id))
    }));

    res.status(200).json({
      dogs: results,
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    });
  } catch (err) {
    next(err);
  }
};

// GET /api/users/:userId/dogs?search=
exports.listDogs = async (req, res, next) => {
  try {
    const search = (req.query.search ?? '').toString().trim();
    const dogs = await Dog.find(buildDogQuery({ search, userId: req.params.userId })).lean();
    res.status(200).json(dogs);
  } catch (err) {
    next(err);
  }
};

// POST /api/dogs/:id/photos
exports.uploadPhotos = async (req, res, next) => {
  try {
    const dog = await loadOwnedDog(req, res);
    if (!dog) return;
    if (!req.files?.length) {
      return res.status(400).json({ error: 'At least one photo is required' });
    }
    if (dog.photos.length + req.files.length > 5) {
      return res.status(400).json({ error: 'A dog can have at most 5 photos' });
    }

    const filenames = [];
    try {
      for (const file of req.files) {
        filenames.push(await dogPhotos.savePhoto(file));
      }
      dog.photos.push(...filenames);
      await dog.save();
    } catch (err) {
      await dogPhotos.removePhotos(filenames);
      throw err;
    }

    res.status(200).json(dog);
  } catch (err) {
    next(err);
  }
};

// DELETE /api/dogs/:id/photos/:filename
exports.deletePhoto = async (req, res, next) => {
  try {
    const dog = await loadOwnedDog(req, res);
    if (!dog) return;
    const { filename } = req.params;
    if (!dog.photos.includes(filename)) {
      return res.status(404).json({ error: 'Photo not found' });
    }

    dog.photos = dog.photos.filter((photo) => photo !== filename);
    await dog.save();
    await dogPhotos.removePhoto(filename);

    res.status(200).json(dog);
  } catch (err) {
    next(err);
  }
};

// POST /api/users/:userId/dogs
exports.createDog = async (req, res, next) => {
  try {
    const { userId } = req.params;
    const fields = pickDogFields(req.body);

    if (!fields.name) {
      return res.status(400).json({ error: 'name is required' });
    }
    if (!validateDogFields(fields, res)) return;

    const exactName = { $regex: `^${escapeRegex(fields.name)}$`, $options: 'i' };
    const duplicate = await Dog.exists({ userId, name: exactName });

    if (duplicate) {
      return res.status(409).json({ error: 'You already have a dog with that name' });
    }

    const dog = await Dog.create({ ...fields, userId });

    res.status(201).location(`/api/dogs/${dog._id}`).json(dog);
  } catch (err) {
    next(err);
  }
};

// GET /api/dogs/:id
exports.getDog = async (req, res, next) => {
  try {
    const dog = await loadOwnedDog(req, res);
    if (!dog) return;

    res.status(200).json(dog);
  } catch (err) {
    next(err);
  }
};

// PATCH /api/dogs/:id
exports.updateDog = async (req, res, next) => {
  try {
    const fields = pickDogFields(req.body);

    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'No updatable fields provided' });
    }
    if (!validateDogFields(fields, res)) return;

    const dog = await loadOwnedDog(req, res);
    if (!dog) return;

    dog.set(fields);
    await dog.save();

    res.status(200).json(dog);
  } catch (err) {
    next(err);
  }
};

// DELETE /api/dogs/:id
exports.deleteDog = async (req, res, next) => {
  try {
    const dog = await loadOwnedDog(req, res);
    if (!dog) return;

    const filenames = [...dog.photos];
    await dog.deleteOne();
    await dogPhotos.removePhotos(filenames);
    res.status(204).end();
  } catch (err) {
    next(err);
  }
};
