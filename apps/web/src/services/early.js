// Requests sent before the component that shows their answer exists. Each answer is taken once; what nobody took is
// forgotten when the page that asked is left, so an old answer is never shown later.
const waiting = new Map();

export function requestEarly(paths, request) {
  const sent = paths.filter(path => !waiting.has(path)).map(path => {
    const answer = request(path);
    answer.catch(() => {}); // Whoever takes it handles the failure.
    waiting.set(path, answer);
    return [path, answer];
  });
  return () => { for (const [path, answer] of sent) if (waiting.get(path) === answer) waiting.delete(path); };
}

export function takeEarly(path) {
  const answer = waiting.get(path);
  waiting.delete(path);
  return answer;
}
