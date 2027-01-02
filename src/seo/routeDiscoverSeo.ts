/**
 * Discover-route SEO that first paint does not need.
 * RouteSeo loads this after the path is known, so the catalog stays out of
 * the entry chunk.
 */
import { applySeo, registerDiscoverSeo, resolveSeo, type SeoEntry } from '../lib/seo';
import { attachDiscoverFaq } from './faqSchema';

export async function applyLandingSeo(seo: SeoEntry): Promise<void> {
  const { LANDING_FAQ } = await import('./landingFaq');
  applySeo(attachDiscoverFaq(seo, LANDING_FAQ));
}

export async function applyDiscoverPathSeo(
  pathname: string,
  search: string,
  path: string,
  keepTitle = false
): Promise<void> {
  const [{ PUBLIC_PAGE_META }, { publicPageFor }] = await Promise.all([
    import('./publicPageMeta'),
    import('./publicPages'),
  ]);
  registerDiscoverSeo(PUBLIC_PAGE_META);
  const seo = resolveSeo(pathname, search);
  const page = publicPageFor(path);
  applySeo(page ? attachDiscoverFaq(seo, page.faqs) : seo, keepTitle);
}
