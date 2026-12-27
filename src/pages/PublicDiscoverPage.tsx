/**
 * Public discover page for a Poker Arena tool or feature.
 *
 * Signed-out visitors and crawlers read this at the same path the signed-in
 * app uses. AuthGuard renders it only when there is no session, so logged-in
 * play is unchanged. The prerender renders the same component.
 */
import { Link, useLocation } from 'react-router-dom';
import ArenaWorkspaceHeader from '../components/lobby/ArenaWorkspaceHeader';
import '../components/ops/ArenaOps.css';
import { WEB_ORIGIN } from '../lib/appBase';
import { signInUrl } from '../lib/signIn';
import { normalisePath } from '../lib/seo';
import { publicPageFor } from '../seo/publicPages';
import styles from './PokerArenaLandingPage.module.css';

const SIGN_UP_URL = `${WEB_ORIGIN}/auth/signup?redirect=${encodeURIComponent('/hub/club-arena')}`;

export default function PublicDiscoverPage({ path }: { path?: string }) {
  const location = useLocation();
  const key = path || normalisePath(location.pathname);
  const page = publicPageFor(key);

  if (!page) {
    return (
      <article className={styles.page}>
        <div className={`${styles.workspace} arena-workspace`}>
          <ArenaWorkspaceHeader
            area="dashboard"
            title="Poker Arena"
            summary="This Public Page Is Not Available."
          />
        </div>
      </article>
    );
  }

  return (
    <article className={styles.page}>
      <div className={`${styles.workspace} arena-workspace`}>
        <ArenaWorkspaceHeader
          area="dashboard"
          context="Smarter.Poker"
          title={page.heading}
          summary={page.answer}
        />

        <section className="arena-case arena-ops-case">
          <p className={styles.copy}>{page.answer}</p>
          <p className={styles.copy}>
            Poker Arena Runs Private Club Games On Smarter.Poker. Sign In To Open The Live Tool.
            Every Player Gets 500+ Free Diamonds When They Sign Up. No Buy In Necessary To Create An
            Account. Club Commander Is Not Free For Rooms. Public Pages Never Show A Wallet, A Seat
            Or A Live Table. Read The Help Center And The Legal Center Before You Sit Down, Then
            Create A Free Account When You Are Ready To Play With Your Club.
          </p>
          <div className={styles.ctaRow}>
            <div className="arena-switch arena-ops-keys">
              <a href={signInUrl(page.path)}>Sign In</a>
            </div>
            <div className="arena-switch arena-ops-keys arena-ops-primary">
              <a href={SIGN_UP_URL}>Create Account</a>
            </div>
          </div>
        </section>

        <section className="arena-case arena-ops-case" aria-labelledby="facts-heading">
          <div className="arena-section-title">
            <h2 id="facts-heading">Facts</h2>
            <small>{page.facts.length}</small>
          </div>
          <ul className={styles.rows}>
            {page.facts.map((fact) => (
              <li key={fact.label} className={styles.row}>
                <h3 className={styles.rowTitle}>{fact.label}</h3>
                <p className={styles.copy}>{fact.value}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="arena-case arena-ops-case" aria-labelledby="faq-heading">
          <div className="arena-section-title">
            <h2 id="faq-heading">Frequently Asked Questions</h2>
            <small>{page.faqs.length}</small>
          </div>
          <ul className={styles.rows}>
            {page.faqs.map((item) => (
              <li key={item.question} className={styles.row}>
                <h3 className={styles.rowTitle}>{item.question}</h3>
                <p className={styles.copy}>{item.answer}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="arena-case arena-ops-case" aria-labelledby="links-heading">
          <div className="arena-section-title">
            <h2 id="links-heading">Related Pages</h2>
            <small>Public</small>
          </div>
          <nav className={styles.links} aria-label="Related Poker Arena Pages">
            {page.links.map((link) => (
              <Link key={link.to} className={styles.link} to={link.to}>
                {link.label}
              </Link>
            ))}
          </nav>
        </section>
      </div>
    </article>
  );
}
