import { generatedProduct } from './productGallery.js';

// Display copy for generated products, whose stored description is only a placeholder. It says what this type of
// product is for and nothing about size, material, quality or delivery that the catalogue does not state.
const copy = {
  'cotton-shirt': 'A cotton shirt to wear on its own or as a layer.',
  'linen-trousers': 'Linen trousers for warm days, at home or out.',
  'wool-jacket': 'A wool jacket to put on when the weather turns cool.',
  'everyday-scarf': 'A scarf to finish an outfit or keep the wind out.',
  'desk-lamp': 'A lamp for reading, working or studying at a desk.',
  'ceramic-bowl': 'A ceramic bowl for the table, the kitchen or an open shelf.',
  'cotton-towel': 'A cotton towel for the bathroom or a guest room.',
  'oak-shelf': 'An oak shelf for books, plants and the things you like to see.',
  'usb-cable': 'A USB cable to keep at your desk or in your bag.',
  'wireless-mouse': 'A mouse without a cable, for a tidier desk.',
  'phone-stand': 'A stand that holds your phone upright while you work, cook or watch.',
  headphones: 'Headphones for music, films and podcasts.',
  'hand-cream': 'Hand cream to keep by the sink, at your desk or in a bag.',
  'face-cleanser': 'A face cleanser for your morning or evening routine.',
  'hair-brush': 'A hair brush for everyday styling.',
  'soap-bar': 'A bar of soap for the sink or the shower.',
  notebook: 'A notebook for lists, plans and ideas.',
  'travel-journal': 'A journal for writing down where you went and what you saw.',
  'history-book': 'A history book for your own shelf, or for someone who loves the past.',
  'sketch-pad': 'A sketch pad for drawing at home, in class or outdoors.',
  'canvas-bag': 'A canvas bag for shopping, books and everyday carrying.',
  'leather-belt': 'A leather belt to wear with trousers or jeans.',
  'key-holder': 'A key holder that keeps your keys together in one place.',
  'watch-strap': 'A strap to replace a worn one, or to give your watch a new look.',
  'yoga-mat': 'A mat for yoga, stretching and floor exercises.',
  'water-bottle': 'A water bottle for the desk, the gym or the road.',
  'training-gloves': 'Gloves to wear while you train.',
  'jump-rope': 'A jump rope for warming up or a quick workout.',
  'olive-oil': 'Olive oil for cooking, dressing and dipping bread.',
  'coffee-beans': 'Coffee beans to grind and brew the way you like.',
  'date-syrup': 'Date syrup to pour over breakfast or stir into baking.',
  'herbal-tea': 'Herbal tea for a quiet cup at any time of day.',
  'storage-box': 'A box for putting away the things that have no place yet.',
  'reusable-cup': 'A cup to fill again and again, at home or on the way.',
  umbrella: 'An umbrella to keep by the door for rainy days.',
  'desk-organizer': 'An organizer for the pens, notes and small things on your desk.',
};
const placeholder = /^Synthetic [a-z][a-z &-]* catalogue listing\.?$/i;

// Both the name and the description must be generated. Whatever a merchant wrote is returned unchanged.
export function productDescription(product) {
  const written = product?.description;
  if (!placeholder.test(written?.trim() ?? '')) return written || '';
  const generated = generatedProduct(product);
  return generated ? copy[generated.slug] : written;
}
