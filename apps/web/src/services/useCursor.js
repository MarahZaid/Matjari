import { useState } from 'react';
import { cursorHistory } from './products.js';

export function useCursor(scope) {
  const [history, setHistory] = useState({ scope, cursors: [''] });
  const current = cursorHistory(history, scope);
  if (history.scope !== scope) setHistory(current);
  return {
    cursor: current.cursors.at(-1),
    previous: current.cursors.length > 1,
    move: (direction, next) => setHistory(value => cursorHistory(value, scope, direction, next)),
    reset: () => setHistory({ scope, cursors: [''] }),
  };
}
