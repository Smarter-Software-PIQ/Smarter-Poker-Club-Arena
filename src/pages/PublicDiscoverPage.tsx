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
import { signInUrl, toWebPath } from '../lib/signIn';
import { normalisePath } from '../lib/seo';
import { publicPageFor } from '../seo/publicPages';
import styles from './PokerArenaLandingPage.module.css';

export default function PublicDiscoverPage({ path }: { path?: string }) {
  const location = useLocation();
  const key = path || normalisePath(location.pathname);
  const page = publicPageFor(key);
  // Signing in comes back to exactly the address that was asked for.
  const back = key + location.search + location.hash;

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
          context="Poker Arena"
          title={page.heading}
          summary={page.answer}
        />

        <section className="arena-case arena-ops-case">
          <div className="arena-switch arena-ops-keys arena-ops-primary">
            <a href={signInUrl(back)}>Sign In</a>
            <a href={`${WEB_ORIGIN}/auth/signup?redirect=${encodeURIComponent(toWebPath(back))}`}>
              Create Account
            </a>
          </div>
          <p className={styles.copy}>{page.answer}</p>
          <p className={styles.copy}>
            Every Player Gets 500+ Free Diamonds When They Sign Up. No Buy In Necessary To Create An
            Account.
          </p>
          <p className={styles.copy}>
            Create Your Own Club, Or Join One With An Invite Code From Its Owner. Play From Your
            Browser Or The Mobile App. Every Table Runs On A Server Side Shuffle With Collusion
            Detection, And The Rules Are Public. Wallets, Seats And Live Tables Stay Private To The
            Players In The Club.
          </p>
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
