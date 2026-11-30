const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const uploadDir = path.resolve(
  process.env.DOG_UPLOAD_DIR || path.join(__dirname, '..', 'uploads')
);

function getImageExtension(file) {
  const { buffer, mimetype } = file;
  if (
    mimetype === 'image/jpeg' &&
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return 'jpg';
  }
  if (
    mimetype === 'image/png' &&
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return 'png';
  }
  if (
    mimetype === 'image/webp' &&
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

async function savePhoto(file) {
  const extension = getImageExtension(file);
  if (!extension) {
    const error = new Error('Only valid JPEG, PNG, and WebP images are allowed');
    error.status = 400;
    throw error;
  }

  await fs.mkdir(uploadDir, { recursive: true });
  const filename = `${crypto.randomUUID()}.${extension}`;
  await fs.writeFile(path.join(uploadDir, filename), file.buffer, { flag: 'wx' });
  return filename;
}

async function removePhoto(filename) {
  if (!/^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(filename)) {
    throw new Error('Invalid stored photo filename');
  }
  try {
    await fs.unlink(path.join(uploadDir, filename));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function removePhotos(filenames) {
  await Promise.all(filenames.map(removePhoto));
}

module.exports = { uploadDir, savePhoto, removePhoto, removePhotos };
