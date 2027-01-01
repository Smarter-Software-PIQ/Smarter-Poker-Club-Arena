import { useEffect, useState } from 'react';
import { type ClubDropoffReport, readClubDropoffReport } from '../../lib/clubDropoffReport';
import { DROPOFF_DAYS, dropoffHasContent, sharePercent } from '../../lib/clubDropoffView';
import { reportError } from '../../utils/errorReporter';
import './ClubDropoffCase.css';

/**
 * WHERE SESSIONS END (2027-01-01), a section of the Club Data page.
 *
 * Which pages members were on when their session ended. Page history is kept
 * for 24 hours, so this is a Last 24 Hours report and has no window switch.
 * Two readouts (Sessions, Pages Seen) and a ledger of the top pages with
 * Visits, Ended Here and Share. #SmarterDesign: the arena workspace's own
 * case, meters and ledger rows.
 *
 * The section owns its one read (src/lib/clubDropoffReport.ts), which the
 * database answers to the club's owner only. It prints nothing unless that
 * answer has sessions or pages: a club that hides locations, any other
 * viewer, a failed read and a database without the reader all leave the page
 * exactly as it was.
 */

const FIRST_ROWS = 8;

export default function ClubDropoffCase({ clubId }: { clubId: string }) {
  const [report, setReport] = useState<ClubDropoffReport | null>(null);
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setReport(null);
    setShowAll(false);
    readClubDropoffReport(clubId, DROPOFF_DAYS)
      .then((answer) => {
        if (alive) setReport(answer);
      })
      .catch((error) => reportError(error, 'ClubDropoffCase.read'));
    return () => {
      alive = false;
    };
  }, [clubId]);

  if (!report || !dropoffHasContent(report)) return null;
  const pages = report.pages;
  const listed = showAll ? pages : pages.slice(0, FIRST_ROWS);
  const pagesSeen = pages.reduce((sum, page) => sum + page.visits, 0);
  return (
    <section className="arena-case club-dropoff" aria-label="Where Sessions End">
      <h2 className="arena-section-title">
        Where Sessions End
        <small>Last 24 Hours</small>
      </h2>
      <dl className="club-dropoff__meters">
        <div className="arena-meter">
          <dt>Sessions</dt>
          <dd>{report.sessions.toLocaleString('en-US')}</dd>
        </div>
        <div className="arena-meter" data-tone="live">
          <dt>Pages Seen</dt>
          <dd>{pagesSeen.toLocaleString('en-US')}</dd>
        </div>
      </dl>
      <ol className="club-dropoff__rows" aria-label="Pages Where Sessions Ended">
        {listed.map((page) => (
          <li key={`${page.area}\u0000${page.page}`} className="arena-ledger-row club-dropoff__row">
            <strong className="club-dropoff__page">
              {page.area} {'\u00b7'} {page.page}
            </strong>
            <span className="club-dropoff__figure">
              <small>Visits</small>
              {page.visits.toLocaleString('en-US')}
            </span>
            <span className="club-dropoff__figure">
              <small>Ended Here</small>
              {page.endedHere.toLocaleString('en-US')}
            </span>
            <span className="club-dropoff__figure" data-tone="live">
              <small>Share</small>
              {sharePercent(page.share)}
            </span>
          </li>
        ))}
      </ol>
      {pages.length > FIRST_ROWS && (
        <div className="arena-switch club-dropoff__more">
          <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll
              ? 'Show Fewer Pages'
              : `Show All ${pages.length.toLocaleString('en-US')} Pages`}
          </button>
        </div>
      )}
    </section>
  );
}
