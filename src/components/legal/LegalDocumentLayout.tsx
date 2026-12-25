import { useEffect, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import styles from './LegalDocumentLayout.module.css';
import PageBar from '../help/PageBar';
import ArenaWorkspaceHeader from '../lobby/ArenaWorkspaceHeader';
import '../ops/ArenaOps.css';
import { resolveSeo } from '../../lib/seo';

export interface LegalDocumentSection {
  id: string;
  title: string;
  content: ReactNode;
}

interface LegalDocumentLayoutProps {
  documentCode: string;
  title: string;
  summary: string;
  lastUpdated: string;
  sections: LegalDocumentSection[];
}

const DOCUMENTS = [
  { path: '/legal/fair-gaming', label: 'Fair Gaming' },
  { path: '/legal/tos', label: 'Terms Of Service' },
  { path: '/legal/privacy', label: 'Privacy Policy' },
  { path: '/legal/promotions', label: 'Promotion Rules' },
];

export default function LegalDocumentLayout({
  documentCode,
  title,
  summary,
  lastUpdated,
  sections,
}: LegalDocumentLayoutProps) {
  const location = useLocation();

  // A link from another route can arrive before this lazy document has mounted.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (!id || !sections.some((section) => section.id === id)) return;
    const section = document.getElementById(id);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'center' });
  }, [location.hash, sections]);

  /*
   * AEO phase 3 (2026-09-18): the tab title was built from `title`, which is
   * the visible heading. The head that a crawler reads comes from
   * resolveSeo, and once the public titles were prefixed with the product
   * name the two disagreed, so the title changed the moment the page
   * hydrated. Both now come from resolveSeo, which is the one place that
   * decides what this route is called. The heading stays the bare document
   * name, because on a page already headed "Poker Arena Legal Center" the
   * prefix is noise.
   */
  useEffect(() => {
    const seo = resolveSeo(location.pathname);
    const name = seo.title || title;
    document.title = name.includes('Smarter.Poker') ? name : `${name} | Smarter.Poker`;
  }, [location.pathname, title]);

  return (
    <div className={`${styles.page} arena-workspace`}>
      {/* Dan, 2026-10-17: no eyebrow, no giant title, no summary paragraph.
          The breadcrumb names the document; what it covers is behind the "?";
          the effective date prints with the document, in its footer.
          #SmarterDesign (Dan 2026-11-27): the breadcrumb back to the Legal
          Center sits above the arena mast, which carries the title and the
          chrome "?". */}
      <PageBar className={styles.bar} title={title} titleAs={false} showHelp={false}>
        <nav className={styles.breadcrumbs} aria-label="Breadcrumb">
          <Link to="/legal">Legal Center</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{title}</span>
        </nav>
      </PageBar>
      <ArenaWorkspaceHeader area="handreview" title={title} summary={summary} />

      <div className={styles.documentGrid}>
        <aside className={styles.indexRail}>
          <div className={`${styles.indexPlate} arena-case arena-ops-case`}>
            <nav aria-label={`${title} Sections`}>
              {sections.map((section, index) => (
                <a href={`#${section.id}`} key={section.id} className="arena-ledger-row">
                  <span>{String(index + 1).padStart(2, '0')}</span>
                  {section.title}
                </a>
              ))}
            </nav>
          </div>
        </aside>

        <article className={`${styles.document} arena-case arena-ops-case`} aria-label={title}>
          {sections.map((section, index) => (
            <section id={section.id} key={section.id} tabIndex={-1}>
              <div className={styles.sectionHeading}>
                <span aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
                <h2 className="arena-section-title">{section.title}</h2>
              </div>
              <div className={styles.sectionBody}>{section.content}</div>
            </section>
          ))}

          <footer className={styles.documentFooter}>
            <span>
              {documentCode} · Effective {lastUpdated}
            </span>
            <a href="mailto:support@smarter.poker">Support@Smarter.Poker</a>
          </footer>
        </article>
      </div>

      <nav
        className={`${styles.documentSwitchboard} arena-switch arena-ops-keys`}
        aria-label="Legal Documents"
      >
        {DOCUMENTS.map((document) => (
          <Link
            to={document.path}
            key={document.path}
            aria-current={location.pathname === document.path ? 'page' : undefined}
          >
            {document.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
