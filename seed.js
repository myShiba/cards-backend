const mongoose = require('mongoose');
require('dotenv').config();
const { User, Dog } = require('./models');
const dogPhotos = require('./services/dogPhotos');

const url = process.env.SEED_MONGODB_URI || process.env.MONGODB_URI || 'mongodb://localhost:27018/DogsDB';

// Photos come from the Dog CEO API (https://dog.ceo/dog-api/), which serves
// images from the Stanford Dogs dataset. `photoBreed` is the Dog CEO breed path.
const PHOTOS_PER_DOG = 2;

const dogs = [
  { name: 'Bella', breed: 'Labrador Retriever', photoBreed: 'labrador', age: 3, gender: 'female', size: 'large', location: 'Orlando, FL', price: 250, description: 'Friendly and energetic. Loves fetch and swimming.' },
  { name: 'Max', breed: 'Beagle', photoBreed: 'beagle', age: 2, gender: 'male', size: 'medium', location: 'Tampa, FL', price: 200, description: 'Loves walks and company. Follows his nose everywhere.' },
  { name: 'Luna', breed: 'German Shepherd', photoBreed: 'german/shepherd', age: 4, gender: 'female', size: 'large', location: 'Miami, FL', price: 300, description: 'Smart and well trained. Knows sit, stay and down.' },
  { name: 'Charlie', breed: 'Mixed Breed', photoBreed: 'mix', age: 1, gender: 'male', size: 'small', location: 'Orlando, FL', price: 150, description: 'A playful young pup who gets along with everyone.' },
  { name: 'Daisy', breed: 'Golden Retriever', photoBreed: 'retriever/golden', age: 5, gender: 'female', size: 'large', location: 'Jacksonville, FL', price: 275, description: 'Gentle and great with families and kids.' },
  { name: 'Kenji', breed: 'Shiba Inu', photoBreed: 'shiba', age: 3, gender: 'male', size: 'medium', location: 'Orlando, FL', price: 400, description: 'Independent, clean and full of personality.' },
  { name: 'Nova', breed: 'Siberian Husky', photoBreed: 'husky', age: 2, gender: 'female', size: 'large', location: 'Gainesville, FL', price: 325, description: 'High energy and very vocal. Needs an active home.' },
  { name: 'Waffles', breed: 'Pembroke Welsh Corgi', photoBreed: 'pembroke', age: 4, gender: 'male', size: 'small', location: 'Tampa, FL', price: 350, description: 'Short legs, big heart. Loves belly rubs.' },
  { name: 'Peanut', breed: 'Pug', photoBreed: 'pug', age: 6, gender: 'male', size: 'small', location: 'Miami, FL', price: 180, description: 'Calm couch buddy who snores a little.' },
  { name: 'Rosie', breed: 'Dachshund', photoBreed: 'dachshund', age: 3, gender: 'female', size: 'small', location: 'Sarasota, FL', price: 220, description: 'Curious and brave. Loves burrowing in blankets.' },
  { name: 'Duke', breed: 'Boxer', photoBreed: 'boxer', age: 5, gender: 'male', size: 'large', location: 'Orlando, FL', price: 240, description: 'Goofy and loyal. Great running partner.' },
  { name: 'Coco', breed: 'Standard Poodle', photoBreed: 'poodle/standard', age: 2, gender: 'female', size: 'large', location: 'Fort Lauderdale, FL', price: 380, description: 'Very smart, low shedding and eager to learn.' },
  { name: 'Biscuit', breed: 'Chihuahua', photoBreed: 'chihuahua', age: 7, gender: 'male', size: 'small', location: 'Tallahassee, FL', price: 120, description: 'Tiny but confident. Prefers a quiet home.' },
  { name: 'Ghost', breed: 'Samoyed', photoBreed: 'samoyed', age: 1, gender: 'male', size: 'large', location: 'Orlando, FL', price: 450, description: 'Fluffy, smiley and always happy to see you.', status: 'pending' },
  { name: 'Pepper', breed: 'French Bulldog', photoBreed: 'bulldog/french', age: 3, gender: 'female', size: 'small', location: 'Miami, FL', price: 500, description: 'Playful apartment dog with a big personality.' },
  { name: 'Bruno', breed: 'Rottweiler', photoBreed: 'rottweiler', age: 4, gender: 'male', size: 'extra-large', location: 'Jacksonville, FL', price: 260, description: 'Protective and gentle once he knows you.' },
  { name: 'Dot', breed: 'Dalmatian', photoBreed: 'dalmatian', age: 2, gender: 'female', size: 'large', location: 'Tampa, FL', price: 290, description: 'Athletic and spotted. Loves long runs.', status: 'adopted' },
  { name: 'Mochi', breed: 'Pomeranian', photoBreed: 'pomeranian', age: 3, gender: 'female', size: 'small', location: 'Orlando, FL', price: 320, description: 'A little fluffball who loves attention.' },
  { name: 'Hachi', breed: 'Akita', photoBreed: 'akita', age: 5, gender: 'male', size: 'extra-large', location: 'Gainesville, FL', price: 350, description: 'Loyal and calm. Best as the only dog at home.' },
  { name: 'Lily', breed: 'Shih Tzu', photoBreed: 'shihtzu', age: 8, gender: 'female', size: 'small', location: 'Sarasota, FL', price: 140, description: 'Sweet senior lap dog looking for a calm retirement.' }
];

async function downloadPhotos(photoBreed, count) {
  const filenames = [];
  try {
    const listRes = await fetch(`https://dog.ceo/api/breed/${photoBreed}/images/random/${count}`);
    if (!listRes.ok) throw new Error(`Dog CEO API returned ${listRes.status}`);
    const { message: imageUrls } = await listRes.json();

    for (const imageUrl of imageUrls) {
      const imgRes = await fetch(imageUrl);
      if (!imgRes.ok) continue;
      const buffer = Buffer.from(await imgRes.arrayBuffer());
      const mimetype = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0];
      try {
        filenames.push(await dogPhotos.savePhoto({ buffer, mimetype }));
      } catch {
        // Skip images that aren't valid JPEG/PNG/WebP.
      }
    }
  } catch (err) {
    console.warn(`  Could not download photos for ${photoBreed}: ${err.message}`);
  }
  return filenames;
}

async function seedDB() {
  try {
    await mongoose.connect(url);
    console.log('Connected to MongoDB server via Mongoose');

    console.warn('Resetting database seed data: deleting all users and dogs.');
    const oldDogs = await Dog.find({}, 'photos');
    for (const dog of oldDogs) {
      await dogPhotos.removePhotos(dog.photos || []).catch(() => {});
    }
    await Dog.deleteMany({});
    await User.deleteMany({});

    const user = await User.create({
      shelterName: 'MyShiba Official Shelter',
      login: 'myshibashelter',
      password: 'ucf123!', // hashed by the User model before saving
      email: 'johnaedo@example.com',
      role: 'shelter'
    });
    console.log('Created shelter account: myshibashelter');

    const userIdStr = user._id.toString();
    console.log(`Downloading ${PHOTOS_PER_DOG} photos per dog into ${dogPhotos.uploadDir}`);
    const docs = [];
    for (const { photoBreed, ...dog } of dogs) {
      const photos = await downloadPhotos(photoBreed, PHOTOS_PER_DOG);
      console.log(`  ${dog.name} (${dog.breed}): ${photos.length} photo(s)`);
      docs.push({ ...dog, photos, userId: userIdStr });
    }
    await Dog.insertMany(docs);

    console.log(`Seeded ${dogs.length} dogs for user myshibashelter.`);
    console.log('Database seeding complete.');
  } catch (err) {
    console.error('Error seeding database:', err);
    if (/getaddrinfo EAI_AGAIN mongodb\b/.test(err.message)) {
      console.error(
        'The hostname "mongodb" is only available inside Docker Compose. ' +
        'Start the existing MongoDB container if needed, then run ' +
        '"MONGODB_URI=mongodb://localhost:27018/DogsDB npm run seed" from the backend directory.'
      );
    }
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seedDB();
