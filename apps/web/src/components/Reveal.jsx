import { useLayoutEffect, useRef } from 'react';
import { prepare, release } from '../services/reveal.js';

// Reveals itself when it scrolls into view or, with `group`, each of its children in turn.
export default function Reveal({ as: Tag = 'div', group = false, enter = false, children, ...props }) {
  const ref = useRef(null);
  // Children come and go with every filter and page, so this looks for new ones after each render.
  useLayoutEffect(() => { prepare(group ? [...ref.current.children] : [ref.current], enter); });
  useLayoutEffect(() => {
    const node = ref.current;
    return () => release([node, ...node.children]);
  }, []);
  return <Tag ref={ref} {...props}>{children}</Tag>;
}
