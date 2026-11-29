const mongoose = require('mongoose');
require('dotenv').config();
const { User, Dog } = require('./models');

const url = process.env.SEED_MONGODB_URI || process.env.MONGODB_URI || 'mongodb://localhost:27018/DogsDB';

const dogs = [
  { name: 'Bella', breed: 'Labrador Retriever', age: 3, gender: 'female', size: 'large', location: 'Orlando, FL', price: 250, description: 'Friendly and energetic.' },
  { name: 'Max', breed: 'Beagle', age: 2, gender: 'male', size: 'medium', location: 'Tampa, FL', price: 200, description: 'Loves walks and company.' },
  { name: 'Luna', breed: 'German Shepherd', age: 4, gender: 'female', size: 'large', location: 'Miami, FL', price: 300, description: 'Smart and well trained.' },
  { name: 'Charlie', breed: 'Mixed Breed', age: 1, gender: 'male', size: 'small', location: 'Orlando, FL', price: 150, description: 'A playful young pup.' },
  { name: 'Daisy', breed: 'Golden Retriever', age: 5, gender: 'female', size: 'large', location: 'Jacksonville, FL', price: 275, description: 'Gentle and great with families.' }
];

async function seedDB() {
  try {
    await mongoose.connect(url);
    console.log('Connected to MongoDB server via Mongoose');

    console.warn('Resetting database seed data: deleting all users and dogs.');
    await Dog.deleteMany({});
    await User.deleteMany({});

    const user = await User.create({
      firstName: 'John',
      lastName: 'Aedo',
      login: 'johnaedo',
      password: 'ucf123!', // hashed by the User model before saving
      email: 'johnaedo@example.com',
      role: 'shelter'
    });
    console.log('Created shelter account: johnaedo');

    const userIdStr = user._id.toString();
    await Dog.insertMany(dogs.map((dog) => ({ ...dog, userId: userIdStr })));

    console.log(`Seeded ${dogs.length} dogs for user johnaedo.`);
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
