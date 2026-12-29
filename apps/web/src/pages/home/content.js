// The home page's photographs all ship with the site: product-images/, store-covers/ and hero/ in public/, each with
// its credits. They stand for a kind of product, so every one leads to that kind and none to a single listing.
import { withQuery } from '../../services/products.js';

const baseUrl = import.meta.env?.BASE_URL || '/';
export function productPhoto(name) {
  const file = width => `${baseUrl}product-images/${name}-${width}.webp`;
  return { src: file(400), srcSet: `${file(400)} 400w, ${file(800)} 800w`, width: 800, height: 600 };
}
const cover = name => ({ src: `${baseUrl}store-covers/${name}.webp`, width: 960, height: 540 });
// The same cover, with a smaller copy in hero/ for the tiles.
const tile = (slug, name) => ({ ...cover(name), src: `${baseUrl}hero/${slug}-480.webp`, srcSet: `${baseUrl}hero/${slug}-480.webp 480w, ${cover(name).src} 960w` });
function heroPhoto(name, widths, width, height) {
  const file = size => `${baseUrl}hero/${name}-${size}.webp`;
  return { src: file(widths[0]), srcSet: widths.map(size => `${file(size)} ${size}w`).join(', '), width, height };
}

// The connected catalogue is searched by the kind of product. The demo has other products, so there the same photo
// opens, and is labelled with, its department.
export function kindLink([label, term, department], live) {
  return live ? { label, to: withQuery('/products', { search: term }) } : { label: department, to: withQuery('/products', { category: department }) };
}
export const uniqueLinks = links => links.filter((link, i) => links.findIndex(other => other.to === link.to) === i);

export const collage = [
  { photo: 'umbrella-10', kind: ['Umbrellas', 'umbrella', 'Accessories'], sizes: '(max-width: 899px) 60vw, 34vw' },
  { photo: 'desk-lamp-10', kind: ['Desk lamps', 'desk lamp', 'Home & Living'], sizes: '(max-width: 899px) 52vw, 26vw' },
  { photo: 'headphones-5', kind: ['Headphones', 'headphones', 'Electronics'], sizes: '(max-width: 899px) 44vw, 22vw' },
  { photo: 'notebook-7', kind: ['Notebooks', 'notebook', 'Books'], sizes: '(max-width: 899px) 40vw, 20vw' },
  { photo: 'ceramic-bowl-4', kind: ['Ceramic bowls', 'ceramic bowl', 'Home & Living'], sizes: '(max-width: 899px) 40vw, 20vw' },
];

export const scenes = [
  { title: 'At the desk', text: 'Good light, clean paper and a place for every pen.', photo: 'desk-lamp-4', detail: 'desk-organizer-1',
    kinds: [['Desk lamps', 'desk lamp', 'Home & Living'], ['Notebooks', 'notebook', 'Books'], ['Desk organizers', 'desk organizer', 'Electronics']] },
  { title: 'Around the table', text: 'Bowls to share from, oil to pour and coffee to finish.', photo: 'olive-oil-9', detail: 'coffee-beans-8',
    kinds: [['Ceramic bowls', 'ceramic bowl', 'Home & Living'], ['Olive oil', 'olive oil', 'Beauty'], ['Coffee beans', 'coffee beans', 'Home & Living']] },
  { title: 'Out the door', text: 'A bag that holds the day, and cover for when it rains.', photo: 'canvas-bag-9', detail: 'umbrella-4',
    kinds: [['Canvas bags', 'canvas bag', 'Fashion'], ['Umbrellas', 'umbrella', 'Accessories'], ['Water bottles', 'water bottle', 'Sports']] },
];

const departmentPhotos = {
  'home-living': heroPhoto('home-living', [640, 960, 1280, 1840], 1840, 1035),
  fashion: heroPhoto('fashion', [480, 960], 960, 640), electronics: heroPhoto('electronics', [480, 960], 960, 640), accessories: heroPhoto('accessories', [480, 960], 960, 640),
  beauty: tile('beauty', 'beauty-1'), books: tile('books', 'books-3'), sports: tile('sports', 'sports-6'), 'food-grocery': tile('food-grocery', 'food-grocery-6'), other: tile('other', 'other-5'), 'toys-kids': tile('toys-kids', 'other-2'),
};
export const sellPhoto = cover('other-13');

export const departmentSlug = name => name.toLowerCase().replace(/[^a-z]+/g, '-');
// Large tiles first. A department this list does not know follows, without a photo; one that does not exist is left out.
const order = Object.keys(departmentPhotos);
const rank = slug => (order.indexOf(slug) + order.length + 1) % (order.length + 1);
export function arrangeDepartments(categories) {
  return categories.map(category => ({ ...category, photo: departmentPhotos[category.slug] })).sort((a, b) => rank(a.slug) - rank(b.slug)).slice(0, 9);
}
