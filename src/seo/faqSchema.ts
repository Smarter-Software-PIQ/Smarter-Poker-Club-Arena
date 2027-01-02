/**
 * Google's FAQPage data for the landing and the public pages, built from the questions each page shows.
 * Kept out of lib/seo.ts, which every player loads first.
 */
import { canonicalUrl, type JsonLd, type SeoEntry } from '../lib/seo';

function faqPage(path: string, faqs: Array<{ question: string; answer: string }>): JsonLd {
  return {
    '@type': 'FAQPage',
    '@id': `${canonicalUrl(path)}#faq`,
    mainEntity: faqs.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

/** Attach FAQPage schema after the discover catalog loads, without putting that catalog in first paint. */
export function attachDiscoverFaq(
  seo: SeoEntry,
  faqs: Array<{ question: string; answer: string }>
): SeoEntry {
  const graph = Array.isArray(seo.jsonLd) ? [...seo.jsonLd] : seo.jsonLd ? [seo.jsonLd] : [];
  if (graph.some((node) => (node as { '@type'?: string })['@type'] === 'FAQPage')) return seo;
  const path = seo.canonicalPath || '/';
  return { ...seo, jsonLd: [...graph, faqPage(path, faqs)] };
}
