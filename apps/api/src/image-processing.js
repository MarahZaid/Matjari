import sharp from 'sharp';

export const imageMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
export const maxStoredImageBytes = 262144;

export async function inspectImage(bytes, contentType, failOn = 'error') {
  const image = sharp(bytes, { limitInputPixels: 20000000, animated: false, failOn });
  const metadata = await image.metadata();
  if (!imageMimeTypes.includes(`image/${metadata.format}`) || metadata.pages > 1
      || `image/${metadata.format}` !== contentType?.split(';')[0].toLowerCase()) return null;
  return { image, metadata };
}

// Some PNG decoders expose only the first frame. Walk chunk headers to
// reject APNG even when decoder metadata reports a single frame.
function hasPngAnimation(bytes) {
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') return true;
    offset += length + 12;
  }
  return false;
}

export async function productWebp(bytes, contentType) {
  const inspected = await inspectImage(bytes, contentType, 'warning');
  if (!inspected || (inspected.metadata.format === 'png' && hasPngAnimation(bytes))) return null;
  // Decode and orient once. Compression attempts only read the bounded
  // pixel buffer, rather than repeatedly decoding the original upload.
  const { data, info } = await inspected.image.rotate()
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const image = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });

  for (const size of [1600, 1200, 900, 640, 480]) {
    for (const quality of [80, 65, 50, 35]) {
      const output = await image.clone().resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality }).toBuffer();
      if (output.length && output.length <= maxStoredImageBytes) return output;
    }
  }
  return null;
}
