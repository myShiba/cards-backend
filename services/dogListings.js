const { User } = require('../models');

async function addShelterNames(dogs) {
  const userIds = [...new Set(dogs.map((dog) => dog.userId))];
  if (userIds.length === 0) return dogs;

  const users = await User.find({ _id: { $in: userIds } })
    .select('shelterName firstName lastName')
    .lean();
  const usersById = new Map(users.map((user) => [String(user._id), user]));

  return dogs.map((dog) => {
    const user = usersById.get(String(dog.userId));
    const legacyName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
    return {
      ...dog,
      shelterName: user?.shelterName || legacyName || 'Shelter'
    };
  });
}

module.exports = { addShelterNames };
