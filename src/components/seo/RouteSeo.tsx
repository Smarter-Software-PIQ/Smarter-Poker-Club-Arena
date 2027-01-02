/**
 * Applies per-route SEO (title, description, canonical, robots, JSON-LD) as
 * the router moves. Renders nothing. Mounted once beside <Routes> in App.tsx.
 * The table of public routes lives in src/lib/seo.ts.
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { applySeo, isDiscoverableAppPath, normalisePath, resolveSeo } from '../../lib/seo';

export default function RouteSeo() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    const path = normalisePath(pathname);
    const seo = resolveSeo(pathname, search);
    applySeo(seo);
    if (path !== '/' && path !== '/help' && !isDiscoverableAppPath(path)) return;
    let cancelled = false;
    if (path === '/help') {
      void import('../../pages/helpContent').then(({ withHelpFaqSchema }) => {
        if (!cancelled) applySeo(withHelpFaqSchema(seo));
      });
      return () => {
        cancelled = true;
      };
    }
    void import('../../seo/routeDiscoverSeo').then(async (mod) => {
      if (cancelled) return;
      if (path === '/') await mod.applyLandingSeo(seo);
      else await mod.applyDiscoverPathSeo(pathname, search, path);
    });
    return () => {
      cancelled = true;
    };
  }, [pathname, search]);
  return null;
}
