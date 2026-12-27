import { useEffect, useRef, useState } from 'react';
import { coverProblem, sizeProblem } from '../services/coverFile.js';

// The merchant's unsaved choice: a new file, or removal of the current image.
export function useCoverDraft() {
  const [draft, setDraft] = useState({}), attempt = useRef(0), url = useRef('');
  function replace(next) { attempt.current++; if (url.current && url.current !== next.url) URL.revokeObjectURL(url.current); url.current = next.url || ''; setDraft(next); }
  useEffect(() => () => URL.revokeObjectURL(url.current), []);
  function choose(file) {
    if (!file) return;
    const refuse = error => setDraft(current => ({ ...current, error }));
    const problem = coverProblem(file), mine = ++attempt.current;
    if (problem) return refuse(problem);
    const next = URL.createObjectURL(file), image = new Image();
    const settle = error => { if (mine !== attempt.current) return URL.revokeObjectURL(next); if (error) { URL.revokeObjectURL(next); refuse(error); } else replace({ file, url: next, small: image.naturalWidth < 1200 || image.naturalHeight < 675 }); };
    image.onload = () => settle(sizeProblem(image.naturalWidth, image.naturalHeight));
    image.onerror = () => settle('This file could not be opened as an image. Choose another one.');
    image.src = next;
  }
  return { ...draft, choose, reset: () => replace({}), remove: () => replace({ removed: true }) };
}
