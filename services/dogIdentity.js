const crypto = require('node:crypto');

const normalizeText = (value) => String(value ?? '').trim().toLocaleLowerCase('en-US');

const identityValues = (dog) => ({
  name: normalizeText(dog.name),
  breed: normalizeText(dog.breed),
  age: dog.age ?? null,
  gender: normalizeText(dog.gender || 'unknown'),
  size: normalizeText(dog.size || 'unknown'),
  location: normalizeText(dog.location),
  intakeDate: dog.intakeDate instanceof Date
    ? dog.intakeDate.toISOString().slice(0, 10)
    : new Date(dog.intakeDate).toISOString().slice(0, 10),
  price: dog.price ?? 0,
  description: normalizeText(dog.description)
});

const createDogIdentityKey = (dog) =>
  crypto.createHash('sha256').update(JSON.stringify(identityValues(dog))).digest('hex');

module.exports = { createDogIdentityKey };
