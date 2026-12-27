// The API's own limits, checked before anything is sent.
export const coverTypes = ['image/jpeg', 'image/png', 'image/webp'];
export const maxCoverBytes = 5 * 1024 * 1024;
export const maxCoverPixels = 20000000;

// Public covers known to be missing. Emptied whenever a cover changes, so an upload shows without a reload.
export const withoutCover = new Set();

export function coverProblem({ type, size }) {
  if (!coverTypes.includes(type)) return 'Choose a JPEG, PNG or WebP image.';
  if (!size) return 'This file is empty. Choose another image.';
  if (size > maxCoverBytes) return `This image is ${(size / 1024 / 1024).toFixed(1)} MB. The limit is 5 MB.`;
  return '';
}

export function sizeProblem(width, height) {
  return width * height > maxCoverPixels ? `This image is ${width} × ${height} pixels. The limit is 20 megapixels, so make it smaller and try again.` : '';
}

export function coverError(error) {
  if (!error.status) return 'The connection was lost. Check it and try again.';
  if (error.status === 413) return 'This image is larger than the 5 MB limit.';
  if (error.message === 'Invalid or unsupported image' || error.message === 'Invalid image format') return 'This image could not be read. Animated images are not supported; try another JPEG, PNG or WebP.';
  return error.message;
}
