import { useCallback, useEffect, useState } from 'react';
import { ArenaReadings, ArenaRow, ArenaState, type ArenaReading } from '../ops/ArenaOps';
import './ClubHealthCase.css';
import { exactChips, winLossChips } from '../../utils/format';
import { reportError } from '../../utils/errorReporter';
import { membersSeenThisWeek } from '../../services/clubHealth';
import {
  conservationChips,
  readCashierConservation,
  type CashierConservation,
} from '../../services/CashierConservation';
import {
  readClubHealth,
  readHorseRecord,
  readRakeWeeks,
  type ClubHealthNow,
  type HorseRecord,
  type RakeWeek,
} from '../../services/clubHealthView';

/** undefined while it is being read; 'unknown' when it could not be. Neither is ever drawn as nought. */
type Read<T> = T | undefined | 'unknown';
interface Health {
  clubId: string;
  now: ClubHealthNow;
  rake: Read<{ week: RakeWeek; before: RakeWeek }>;
  seen: Read<{ inactive: number; total: number }>;
  balance: Read<CashierConservation>;
  horses: Read<HorseRecord | null>;
}

const known = <T,>(read: Read<T>): read is T => read !== undefined && read !== 'unknown';

/** One reading whose figure may still be coming, or may not have come. */
function reading<T>(
  id: string,
  label: string,
  read: Read<T>,
  draw: (value: T) => Pick<ArenaReading, 'value' | 'sub' | 'tone'>
): ArenaReading {
  if (known(read)) return { id, label, ...draw(read) };
  return { id, label, value: '-', sub: read === undefined ? 'Reading' : 'Could Not Be Read' };
}

const wallets = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'Wallet' : 'Wallets'}`;

/**
 * The Cashier's own check, in its own three answers. It covers the club bank and every player wallet against the chip
 * record, and nothing else is claimed for it.
 */
function balanceAnswer(read: Read<CashierConservation>) {
  if (read === undefined) return { title: 'Checking The Bank And Wallets', line: 'One Moment' };
  if (read === 'unknown')
    return {
      title: 'Could Not Tell If The Chips Balance',
      line: 'The Check Did Not Answer. Try Again In A Minute.',
      signal: 'Not Known',
      tone: 'attention' as const,
    };
  const { bank, players } = read;
  if (bank.status === 'attention' || players.status === 'attention')
    return {
      title: 'The Chips Do Not Balance',
      line: [
        bank.status === 'attention' && `The Bank Is Off By ${conservationChips(bank.drift)}.`,
        players.status === 'attention' &&
          `${wallets(players.mismatches)} ${players.mismatches === 1 ? 'Does' : 'Do'} Not Match The Chip Record.`,
      ]
        .filter(Boolean)
        .join(' '),
      signal: 'Look',
      tone: 'danger' as const,
    };
  if (bank.status === 'incomplete' || players.status === 'incomplete')
    return {
      title: 'Could Not Tell If The Chips Balance',
      line:
        bank.status === 'incomplete'
          ? 'The Bank Has No Starting Record To Check Against.'
          : `${wallets(players.missing)} Had No Starting Record To Check Against.`,
      signal: 'Not Known',
      tone: 'attention' as const,
    };
  return {
    title: 'The Chips Balance',
    line: `The Bank And ${wallets(players.checked)} Match The Chip Record.`,
    signal: 'Yes',
    tone: 'live' as const,
  };
}

const date = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
};

function HorseRecordCase({ record }: { record: HorseRecord }) {
  const { totals, stillOut } = record;
  const weeks = record.weeks.filter((week) => week.visits > 0 || week.rake > 0);
  return (
    <section className="arena-case arena-ops-case" aria-labelledby="club-horse-record">
      <h2 className="arena-section-title" id="club-horse-record">
        Horse Record<small>Last {record.weeks.length} Weeks</small>
      </h2>
      <ArenaReadings
        label="Horse Record Totals"
        readings={[
          { id: 'lent', label: 'Chips Lent', value: exactChips(totals.lent) },
          { id: 'returned', label: 'Chips Returned', value: exactChips(totals.returned) },
          {
            id: 'result',
            label: 'Bank Result',
            value: winLossChips(totals.result),
            tone: totals.result < 0 ? 'danger' : undefined,
          },
          { id: 'rake', label: 'Rake', value: exactChips(totals.rake) },
        ]}
      />
      {weeks.length > 0 && (
        <ul className="club-health__weeks">
          {weeks.map((week) => (
            <li key={week.start}>
              <ArenaRow
                title={`${date(week.start)} To ${date(week.end)}`}
                line={`Lent ${exactChips(week.lent)}. Returned ${exactChips(week.returned)}. Rake ${exactChips(week.rake)}.`}
                signal={winLossChips(week.result)}
                signalTone={week.result < 0 ? 'danger' : 'live'}
                signalLabel={`Bank Result ${winLossChips(week.result)}`}
              />
            </li>
          ))}
        </ul>
      )}
      {stillOut.visits > 0 && (
        <p className="arena-ops-live">
          {`${exactChips(stillOut.lent)} Chips Are Out With Horses Playing Now.`}
        </p>
      )}
      <p className="arena-ops-live">
        Rake Is From Every Hand They Played. It Is Not In The Result.
      </p>
    </section>
  );
}

/**
 * CLUB HEALTH (owner order, 2027-01-02): one place for what an owner opened the Cashier, Player Management, Club
 * Financials, Table Management and the tournament list to put together. The database decides who sees it; for everybody
 * else it asks once and draws nothing. `asked` is the page's Refresh.
 */
export default function ClubHealthCase({
  clubId,
  asked = 0,
}: {
  clubId: string | null;
  asked?: number;
}) {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const again = useCallback(() => setTries((n) => n + 1), []);

  useEffect(() => {
    setFailed(false);
    if (!clubId) return;
    let live = true;
    const fill = <K extends 'rake' | 'seen' | 'balance' | 'horses'>(
      key: K,
      read: Promise<Exclude<Health[K], undefined | 'unknown'>>
    ) =>
      read
        .catch((error): 'unknown' => {
          reportError(error, `ClubHealthCase.${key}`);
          return 'unknown';
        })
        .then((value) => {
          if (live) setHealth((h) => (h && h.clubId === clubId ? { ...h, [key]: value } : h));
        });
    readClubHealth(clubId)
      .then((now) => {
        if (!live) return;
        if (!now) {
          setHealth(null);
          return;
        }
        setHealth({
          clubId,
          now,
          rake: undefined,
          seen: undefined,
          balance: undefined,
          horses: undefined,
        });
        void fill('rake', readRakeWeeks(clubId));
        void fill('seen', membersSeenThisWeek(clubId));
        void fill('balance', readCashierConservation(clubId));
        void fill('horses', readHorseRecord(clubId));
      })
      .catch((error) => {
        reportError(error, 'ClubHealthCase.read');
        if (!live) return;
        setHealth(null);
        setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [clubId, asked, tries]);

  if (failed)
    return (
      <section className="arena-case arena-ops-case" aria-label="Club Health">
        <ArenaState
          tone="error"
          title="Club Health Could Not Be Read"
          actions={
            <button type="button" onClick={again}>
              Try Again
            </button>
          }
        />
      </section>
    );
  if (!health || health.clubId !== clubId) return null;

  const { now, rake, seen, horses } = health;
  const balance = balanceAnswer(health.balance);
  const before = (value: number) => `${exactChips(value)} In The 7 Days Before`;
  return (
    <>
      <section className="arena-case arena-ops-case" aria-labelledby="club-health">
        <h2 className="arena-section-title" id="club-health">
          Club Health<small>Last 7 Days</small>
        </h2>
        <div className="club-health__balance">
          <ArenaRow
            title={balance.title}
            line={balance.line}
            signal={balance.signal}
            signalTone={balance.tone}
            role="status"
          />
        </div>
        <ArenaReadings
          label="Where The Chips Are"
          readings={[
            { id: 'bank', label: 'In The Club Bank', value: exactChips(now.bank) },
            { id: 'wallets', label: 'In Player Wallets', value: exactChips(now.inWallets) },
            { id: 'tables', label: 'At Cash Tables', value: exactChips(now.atTables) },
            ...(now.withHorses > 0
              ? [{ id: 'horses', label: 'With Your Horses', value: exactChips(now.withHorses) }]
              : []),
          ]}
        />
        <ArenaReadings
          label="This Week"
          readings={[
            reading('rake', 'Gross Rake', rake, (r) => ({
              value: exactChips(r.week.rake),
              sub: before(r.before.rake),
            })),
            reading('fees', 'Tournament Fees', rake, (r) => ({
              value: exactChips(r.week.fees),
              sub: before(r.before.fees),
            })),
            {
              id: 'short',
              label: 'Events That Did Not Fill',
              value: now.eventsShort.toLocaleString(),
              sub: now.eventsDue === 0 ? 'None Were Due' : `Of ${now.eventsDue.toLocaleString()}`,
              tone: now.eventsShort > 0 ? 'attention' : undefined,
            },
            reading('seen', 'Members Seen', seen, (s) => ({
              value: (s.total - s.inactive).toLocaleString(),
              sub: `Of ${s.total.toLocaleString()}`,
            })),
          ]}
        />
      </section>
      {horses === 'unknown' && (
        <section className="arena-case arena-ops-case" aria-label="Horse Record">
          <ArenaState
            tone="error"
            title="The Horse Record Could Not Be Read"
            actions={
              <button type="button" onClick={again}>
                Try Again
              </button>
            }
          />
        </section>
      )}
      {known(horses) && horses && (horses.totals.visits > 0 || horses.stillOut.visits > 0) && (
        <HorseRecordCase record={horses} />
      )}
    </>
  );
}
