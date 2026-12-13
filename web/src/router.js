import { useEffect, useState } from 'preact/hooks';

export function useRoute() {
  const read = () => {
    const h = location.hash.replace(/^#/, '') || '/';
    const [path, qs = ''] = h.split('?');
    return { path, parts: path.split('/').filter(Boolean), query: Object.fromEntries(new URLSearchParams(qs)) };
  };
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const on = () => setRoute(read());
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return route;
}

// replace: move on without adding a step to the browser's history, so Back leaves the player
// for the page it was opened from, however many videos played in between.
export const go = (path, { replace = false } = {}) => {
  if (replace) location.replace(`#${path}`);
  else location.hash = path;
};
