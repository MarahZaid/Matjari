import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { categories as demoCategories } from '../../data/marketplace.js';
import { apiMode } from '../../services/api.js';
import { withQuery } from '../../services/products.js';
import { useStoreCategories } from '../../services/useStoreCategories.js';
import { SectionHeading } from '../../components/Marketplace.jsx';
import Reveal from '../../components/Reveal.jsx';
import { CategoryIcon } from '../../ui/categoryIcons.js';
import { arrangeDepartments, departmentSlug } from './content.js';

const demo = demoCategories.map(name => ({ id: name, name, slug: departmentSlug(name) }));

// The header already asked for the categories; this shows the same answer.
export default function Departments() {
  const live = useStoreCategories(), departments = arrangeDepartments(apiMode ? live.categories : demo);
  if (apiMode && live.error) return null;
  return <section className="container section departments-section">
    <SectionHeading title="Shop by department" to="/products" action="All products" />
    {departments.length ? <Reveal as="nav" group className={`departments of-${departments.length}`} aria-label="Departments">{departments.map(({ id, name, slug, photo }) =>
      <Link key={id} className={`department ${slug}`} to={withQuery('/products', apiMode ? { storeCategoryId: id } : { category: name })}>
        {photo ? <img {...photo} sizes={slug === 'home-living' ? '(max-width: 899px) 100vw, 40vw' : slug === 'electronics' ? '(max-width: 899px) 50vw, 32vw' : '(max-width: 899px) 50vw, 24vw'} alt="" loading="lazy" decoding="async" /> : <CategoryIcon category={name} strokeWidth={1.4} aria-hidden="true" />}
        <span>{name}<ArrowUpRight size={20} aria-hidden="true" /></span>
      </Link>)}</Reveal>
      : <div className="departments of-9" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <div key={i} className="department skeleton" />)}</div>}
  </section>;
}
