import { useEffect, useState } from 'react';
import { type ClubDropoffReport, readClubDropoffReport } from '../../lib/clubDropoffReport';
import {
  DROPOFF_DAYS,
  DROPOFF_WINDOWS,
  countedSince,
  dropoffHasContent,
  sharePercent,
} from '../../lib/clubDropoffView';
import { reportError } from '../../utils/errorReporter';
import './ClubDropoffCase.css';

/**
 * WHERE SESSIONS END (2027-01-01), a section of the Club Data page.
 *
 * Which pages members were on when their session ended, over the last 24
 * hours, 7 days or 30 days (one switch). While the count is younger than the
 * window chosen, a line says the day it began. Two readouts (Sessions, Pages Seen) and a ledger of the top pages with
 * Visits, Ended Here and Share. #SmarterDesign: the arena workspace's own
 * case, meters and ledger rows.
 *
 * The section owns its one read (src/lib/clubDropoffReport.ts), which the
 * database answers to the club's owner only. It prints nothing unless that
 * first answer has sessions or pages: a club that hides locations, any other
 * viewer, a failed read and a database without the reader all leave the page
 * exactly as it was.
 */

const FIRST_ROWS = 8;

export default function ClubDropoffCase({ clubId }: { clubId: string }) {
  const [report, setReport] = useState<ClubDropoffReport | null>(null);
  const [asked, setAsked] = useState<{ clubId: string; days: number }>({
    clubId,
    days: DROPOFF_DAYS,
  });
  const [failed, setFailed] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const days = asked.clubId === clubId ? asked.days : DROPOFF_DAYS;

  // Another club's figures never stay on screen under this club's name.
  useEffect(() => setReport(null), [clubId]);

  useEffect(() => {
    let alive = true;
    setShowAll(false);
    setFailed(false);
    readClubDropoffReport(clubId, days)
      .then((answer) => {
        if (alive) setReport(answer);
      })
      .catch((error) => {
        if (alive) setFailed(true);
        reportError(error, 'ClubDropoffCase.read');
      });
    return () => {
      alive = false;
    };
  }, [clubId, days]);

  // The first answer decides whether there is a section. A window chosen on it
  // never takes it away, or the switch would leave with it.
  if (!report?.showLocations) return null;
  if (report.days === DROPOFF_DAYS && !dropoffHasContent(report)) return null;
  const loading = report.days !== days && !failed;
  const since = countedSince(report);
  const pages = report.pages;
  const listed = showAll ? pages : pages.slice(0, FIRST_ROWS);
  const pagesSeen = pages.reduce((sum, page) => sum + page.visits, 0);
  return (
    <section
      className="arena-case club-dropoff"
      aria-label="Where Sessions End"
      aria-busy={loading || undefined}
    >
      <h2 className="arena-section-title">
        Where Sessions End
        <small>Last {DROPOFF_WINDOWS.find((choice) => choice.days === report.days)?.label}</small>
      </h2>
      <div className="arena-switch" role="group" aria-label="Sessions Window">
        {DROPOFF_WINDOWS.map((choice) => (
          <button
            key={choice.days}
            type="button"
            aria-pressed={days === choice.days}
            onClick={() => setAsked({ clubId, days: choice.days })}
          >
            {choice.label}
          </button>
        ))}
      </div>
      {since && <p className="club-dropoff__note">{since}</p>}
      {failed && (
        <p className="club-dropoff__note" role="alert">
          That Window Could Not Be Loaded
        </p>
      )}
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
