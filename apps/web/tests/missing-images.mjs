// Shared by live.browser.mjs and home.browser.mjs. Each missing photo is replaced in its own update, so the first tile says
// nothing about the others. This waits for the end state: every card in `products` (in page order) that has an uploaded photo
// shows the replacement tile and none keeps an image. A photo that is never replaced ends in a timeout.
export async function missingImagesReplaced(page, products, options) {
  const uploaded = products.flatMap((product, i) => product.primaryImage ? [i] : []);
  if (!uploaded.length) throw new Error('No product here has an uploaded photo, so nothing would be checked');
  await page.locator('.product-card').last().scrollIntoViewIfNeeded(); // photos further down load only when they are near
  await page.waitForFunction(([count, wanted]) => {
    const cards = [...document.querySelectorAll('.product-card')];
    return cards.length === count && wanted.every(i => cards[i].querySelector('.image-fallback') && !cards[i].querySelector('img'))
      && ![...document.querySelectorAll('.product-card img')].some(img => img.complete && !img.naturalWidth);
  }, [products.length, uploaded], options);
  return uploaded.length;
}
