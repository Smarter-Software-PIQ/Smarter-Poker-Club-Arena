/**
 * LAW: A PUBLIC ARENA ROUTE CANNOT SHIP WITHOUT DISCOVERABILITY.
 *
 * Round 2 (2026-12-27). The live sitemap listed eight URLs while the app
 * owned more than a hundred routes. A public tool page that shipped without
 * a title, description, canonical, JSON-LD or sitemap entry was invisible
 * to crawlers and looked like the landing page. This law refuses that.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PUBLIC_PATHS, attachDiscoverFaq, resolveSeo, canonicalUrl } from '../src/lib/seo';
import { PUBLIC_PAGES } from '../src/seo/publicPages';
import { PUBLIC_PAGE_META } from '../src/seo/publicPageMeta';

const ROOT = join(__dirname, '..');
const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');

describe('a public arena route ships with discoverability', () => {
  it('every public route has a title, description, canonical and JSON-LD', () => {
    for (const path of PUBLIC_PATHS) {
      const seo = resolveSeo(path);
      expect(seo.index, path).toBe(true);
      expect(seo.title.length, path).toBeGreaterThan(8);
      expect(seo.description.length, path).toBeGreaterThan(60);
      expect(seo.canonicalPath, path).toBe(path);
      expect(canonicalUrl(path), path).toMatch(/^https:\/\/smarter\.poker\/hub\/club-arena/);
      const graph = Array.isArray(seo.jsonLd) ? seo.jsonLd : [seo.jsonLd];
      expect(graph.length, path).toBeGreaterThan(0);
      const types = graph.map((node) => (node as { '@type'?: string })?.['@type']);
      expect(types, path).toContain('BreadcrumbList');
      if (path in PUBLIC_PAGES) {
        const withFaq = attachDiscoverFaq(seo, PUBLIC_PAGES[path].faqs);
        const faqTypes = (Array.isArray(withFaq.jsonLd) ? withFaq.jsonLd : [withFaq.jsonLd]).map(
          (node) => (node as { '@type'?: string })?.['@type']
        );
        expect(faqTypes, path).toContain('FAQPage');
        expect(PUBLIC_PAGE_META[path].title, path).toBe(PUBLIC_PAGES[path].title);
      }
      const orgs = graph.filter(
        (node) => (node as { '@type'?: string })?.['@type'] === 'Organization'
      );
      for (const org of orgs) {
        expect((org as { name?: string }).name, path).toBe('Smarter.Poker');
      }
    }
  });

  it('every discover page carries an answer, facts, FAQ and internal links', () => {
    for (const page of Object.values(PUBLIC_PAGES)) {
      expect(page.answer.length, page.path).toBeGreaterThan(40);
      expect(page.facts.length, page.path).toBeGreaterThan(0);
      expect(page.faqs.length, page.path).toBeGreaterThan(0);
      expect(page.links.length, page.path).toBeGreaterThan(0);
      expect(PUBLIC_PATHS, page.path).toContain(page.path);
    }
  });

  it('the sitemap generator dates every public route and writes llms.txt', () => {
    const sitemap = read('scripts/generate-arena-sitemap.mjs');
    expect(sitemap).toContain('src/seo/publicPages.ts');
    expect(sitemap).toContain('src/seo/publicPageMeta.ts');
    expect(read('src/lib/seo.ts')).not.toContain("from '../seo/publicPages'");
    expect(read('src/lib/seo.ts')).not.toContain("from '../seo/publicPageMeta'");
    expect(read('src/lib/seo.ts')).toContain("'/bankroll-challenge'");
    expect(read('src/prerender/entry-server.tsx')).toContain('attachDiscoverFaq');
    expect(read('src/prerender/entry-server.tsx')).toContain('registerDiscoverSeo');
    expect(sitemap).toContain("writeFileSync(path.join(DIST, 'llms.txt')");
    expect(sitemap).not.toContain('prerendered route(s) with no sitemap entry');
  });

  it('the origin serves a prerendered document when the build wrote one', () => {
    const caddy = read('infra/ca-origin/Caddyfile');
    expect(caddy).toContain('try_files @route {path}/index.html /index.html');
    expect(read('infra/ca-origin/private-record-gateway.caddy-preimage')).toContain(
      'try_files @route {path}/index.html /index.html'
    );
  });

  it('signed-in play is unchanged: AuthGuard still renders children when a session exists', () => {
    const guard = read('src/components/auth/AuthGuard.tsx');
    expect(guard).toContain('isDiscoverableAppPath');
    expect(guard).toContain('PublicDiscoverPage');
    expect(guard).toContain(
      'if (signedOutFallback !== undefined) return <>{signedOutFallback}</>;'
    );
  });

  it('private gameplay and account routes stay noindex', () => {
    for (const path of [
      '/wallet',
      '/settings',
      '/table/abc',
      '/clubs/123/dashboard',
      '/messages',
      '/profile/9',
      '/auth',
      '/health',
      '/admin',
      '/marketplace',
    ]) {
      expect(resolveSeo(path).index, path).toBe(false);
    }
  });
});
