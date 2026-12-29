import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { apiMode } from '../../services/api.js';
import { SectionHeading } from '../../components/Marketplace.jsx';
import Reveal from '../../components/Reveal.jsx';
import { kindLink, productPhoto, scenes, uniqueLinks } from './content.js';

// Editorial pairings of product kinds. The links search the real catalogue; nothing here claims a price or an offer.
export default function Scenes() {
  return <section className="scenes-section"><div className="container section">
    <SectionHeading title="Shop by scene" subtitle="Things that go together, from whichever stores sell them." />
    <Reveal group className="scenes">{scenes.map(({ title, text, photo, detail, kinds }) => <article className="scene" key={title}>
      <div className="scene-photos" aria-hidden="true"><img {...productPhoto(photo)} sizes="(max-width: 699px) 100vw, 50vw" alt="" loading="lazy" decoding="async" /><img {...productPhoto(detail)} sizes="240px" alt="" loading="lazy" decoding="async" /></div>
      <h3>{title}</h3><p>{text}</p>
      <ul>{uniqueLinks(kinds.map(kind => kindLink(kind, apiMode))).map(({ label, to }) => <li key={label}><Link to={to}>{label}<ArrowRight size={16} aria-hidden="true" /></Link></li>)}</ul>
    </article>)}</Reveal>
    <p className="photo-note">Photos on this page show the kind of product and are illustrative.</p>
  </div></section>;
}
