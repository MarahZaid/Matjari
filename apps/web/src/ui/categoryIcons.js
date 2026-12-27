import { createElement } from 'react';
import { BookOpen, Dumbbell, Gem, House, Monitor, Shapes, Shirt, ShoppingBasket, Sparkles } from 'lucide-react';
const icons = { fashion: Shirt, 'home-living': House, electronics: Monitor, beauty: Sparkles, books: BookOpen, accessories: Gem, sports: Dumbbell, 'food-grocery': ShoppingBasket };
const slug = value => String(value || '').toLowerCase().replace(/ & | and /g, '-').replace(/\s+/g, '-');
export const categoryIcon = value => icons[slug(value)] || Shapes;
export const CategoryIcon = ({ category, ...props }) => createElement(categoryIcon(category), props);
