/**
 * Applies per-route SEO (title, description, canonical, robots, JSON-LD) as
 * the router moves. Renders nothing. Mounted once beside <Routes> in App.tsx.
 * The table of public routes lives in src/lib/seo.ts.
 */
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { hasLocalSession } from '../../lib/authUtils';
import { applySeo, isDiscoverableAppPath, normalisePath, resolveSeo } from '../../lib/seo';

export default function RouteSeo() {
  const { pathname, search } = useLocation();
  useEffect(() => {
    const path = normalisePath(pathname);
    const seo = resolveSeo(pathname, search);
    // A signed-in player at one of these addresses sees the app's own page, which names its own tab
    // (Weekly Challenges, Cashier). The public page's title is for whoever is shown the public page.
    const keepTitle = path !== '/features' && isDiscoverableAppPath(path) && hasLocalSession();
    applySeo(seo, keepTitle);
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
      else await mod.applyDiscoverPathSeo(pathname, search, path, keepTitle);
    });
    return () => {
      cancelled = true;
    };
  }, [pathname, search]);
  return null;
}
