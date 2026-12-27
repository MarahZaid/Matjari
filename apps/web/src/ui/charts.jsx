import { useState } from 'react';
import { readable } from './labels.js';

// One series over time. Points are { label, value }; a null value leaves a gap rather than a false zero.
export function LineChart({ points, name, format = value => value.toLocaleString(), tableTitle = 'Show as a table' }) {
  const [hover, setHover] = useState(null);
  const values = points.map(point => point.value).filter(value => value != null);
  const peak = Math.max(0, ...values), scale = peak || 1;
  const x = index => points.length === 1 ? 300 : 600 * index / (points.length - 1);
  const segments = [];
  points.forEach((point, index) => {
    if (point.value == null) return;
    const place = `${x(index)},${150 - 150 * point.value / scale}`;
    if (index && points[index - 1].value != null) segments.at(-1).push(place); else segments.push([place]);
  });
  function track(event) {
    const box = event.currentTarget.getBoundingClientRect();
    setHover(Math.max(0, Math.min(points.length - 1, Math.round((event.clientX - box.left) / box.width * (points.length - 1)))));
  }
  const at = hover == null ? null : points[hover], left = at && `${x(hover) / 6}%`;
  return <div className="activity-chart">
    <div className="activity-scale"><span>{peak > 0 && format(peak)}</span><span>0</span></div>
    <div className="activity-plot" onPointerMove={track} onPointerLeave={() => setHover(null)}>
      <svg viewBox="0 -4 600 158" preserveAspectRatio="none" role="img" aria-label={`${name}, peak ${format(peak)}`}>
        <path d="M0 0H600 M0 75H600 M0 150H600" stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        {segments.map(places => places.length > 1 && <g key={places[0]}>
          <polygon points={`${places[0].split(',')[0]},150 ${places.join(' ')} ${places.at(-1).split(',')[0]},150`} fill="var(--mark-soft)" />
          <polyline points={places.join(' ')} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" fill="none" vectorEffect="non-scaling-stroke" />
        </g>)}
        {points.length === 1 && values.length > 0 && <circle cx="300" cy={150 - 150 * values[0] / scale} r="4" fill="currentColor" />}
      </svg>
      {at && <><span className="chart-cursor" style={{ left }} /><span className="chart-tip" style={{ left, translate: `${hover > points.length * .8 ? '-100%' : hover < points.length * .2 ? '0' : '-50%'} -8px` }}><strong>{at.value == null ? 'Not measured' : format(at.value)}</strong>{at.label}</span></>}
    </div>
    <div className="activity-dates"><span>{points[0]?.label}</span>{points.length > 1 && <span>{points.at(-1).label}</span>}</div>
    <details><summary>{tableTitle}</summary><dl>{points.map((point, index) => <div key={index}><dt>{point.label}</dt><dd>{point.value == null ? 'Not measured' : format(point.value)}</dd></div>)}</dl></details>
  </div>;
}

// With `share`, each row also says what part of the total it is.
export function BarList({ rows, format = value => value.toLocaleString(), share = false }) {
  const peak = Math.max(1, ...rows.map(([, value]) => value)), total = rows.reduce((sum, [, value]) => sum + value, 0);
  return <div className="admin-bars">{rows.map(([label, value]) => <div key={label} title={`${readable(label)}: ${format(value)}`}>
    <span>{label.replaceAll('_', ' ')}</span><div className="admin-track"><i style={{ width: `${100 * value / peak}%` }} /></div><strong>{format(value)}</strong>{share && <small>{total ? Math.round(100 * value / total) : 0}%</small>}
  </div>)}</div>;
}

export function Panel({ title, description, action, children }) {
  return <section className="seller-card"><div className="seller-card-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{action}</div>{children}</section>;
}
