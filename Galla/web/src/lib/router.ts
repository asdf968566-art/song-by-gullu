// Hash routes ("#/orders/12?tab=new") so the static host needs nothing special and links in notifications work.
import { useEffect, useState } from 'preact/hooks';

export interface Route {
  path: string;
  parts: string[];
  query: URLSearchParams;
}

function read(): Route {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = raw.split('?');
  const clean = '/' + path.split('/').filter(Boolean).join('/');
  return { path: clean, parts: clean.split('/').filter(Boolean), query: new URLSearchParams(qs || '') };
}

export function useRoute(): Route {
  const [r, setR] = useState(read);
  useEffect(() => {
    const on = () => {
      setR(read());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return r;
}

export function go(path: string, replace = false) {
  const h = '#' + path;
  if (replace) {
    history.replaceState(null, '', h);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = h;
}

/** Back inside the app, or to a fallback page when the app was opened on this page. */
export function back(fallback = '/') {
  if (history.length > 1 && sessionStorage.getItem('galla-nav')) history.back();
  else go(fallback, true);
}

window.addEventListener('hashchange', () => sessionStorage.setItem('galla-nav', '1'));
