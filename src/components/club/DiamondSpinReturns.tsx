/**
 * THE RETURNS: what every Diamond Spins game took in and paid out.
 *
 * Owner ruling 2026-12-22: no owner could see what a game collected against what
 * it paid, so a table that paid 1.5x every single time ran for two weeks unseen.
 * Three books, never mixed: spins players paid for, spins the club gave away,
 * and the horses' own. Per game and per day, with the prize pool that pays the
 * biggest wins, and the one control the horses' book needs.
 */
import { cutFixed } from '../../utils/format';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  OpsCase,
  OpsCell,
  OpsField,
  OpsFields,
  OpsReading,
  OpsReadings,
  OpsTable,
  OpsTableRow,
} from './DiamondOpsKit';
import {
  DiamondSpinReturnsService,
  RETURNS_BOOKS,
  RETURNS_COMPONENTS,
  returnShare,
  sumReturns,
  type ReturnsBook,
  type ReturnsComponent,
  type SpinReturns,
} from '../../services/DiamondSpinReturnsService';
import { useToast } from '../common/Toast';
import { useIsMounted } from '../../hooks/useIsMounted';
import { useAutoSettle } from '../../hooks/useAutoSettle';
import { DIAMOND_GAME_TITLES } from '../../utils/diamondGameTitles';
import { reportError } from '../../utils/errorReporter';

const BOOK_WORD: Record<ReturnsBook, string> = {
  paid: 'Paid Spins',
  free: 'Free Spins',
  horse: 'Horses',
};
const BOOK_NOTE: Record<ReturnsBook, string> = {
  paid: 'Spins Players Paid For. This Is The Book The Prize Pool Is Built From.',
  free: 'Welcome And Bonus Spins The Club Gave Away, Inside The Welcome Budget.',
  horse: 'The Horses Spin The Same Wheel. Their Book Never Feeds The Players Prize Pool.',
};
const GAME_WORD: Record<ReturnsComponent, string> = {
  wheel: 'Wheel Prizes',
  ...DIAMOND_GAME_TITLES,
};
const DAY_CHOICES = [1, 7, 14, 30] as const;

/** Chips to the cent: these are ledger figures an owner reconciles. */
const chips = (v: number) =>
  v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const share = (v: number | null) => (v === null ? 'None' : `${cutFixed(v * 100, 1)}%`);
/** Above what it took in is worth an owner's look; it is not a fault on a few rounds. */
const shareInk = (v: number | null) => (v === null ? 'muted' : v > 1 ? 'red' : 'blue');
const dayWord = (day: string, today: string) => {
  if (day === today) return 'Today';
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
};

function Pick<T extends string | number>({
  label,
  options,
  value,
  word,
  onPick,
}: {
  label: string;
  options: readonly T[];
  value: T;
  word: (option: T) => string;
  onPick: (option: T) => void;
}) {
  return (
    <div className="arena-switch dops-pick" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          onClick={() => onPick(option)}
        >
          {word(option)}
        </button>
      ))}
    </div>
  );
}

export default function DiamondSpinReturns({ clubId }: { clubId: string | null }) {
  const live = useIsMounted();
  const toast = useToast();
  const [returns, setReturns] = useState<SpinReturns | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const [days, setDays] = useState<number>(14);
  const [book, setBook] = useState<ReturnsBook>('paid');
  const [game, setGame] = useState<ReturnsComponent | 'all'>('all');
  const [cap, setCap] = useState('');
  const [saving, setSaving] = useState(false);
  const read = useRef(0);

  const load = useCallback(async () => {
    if (!clubId) return;
    const mine = ++read.current;
    try {
      const next = await DiamondSpinReturnsService.read(clubId, days);
      if (!live.current || mine !== read.current) return;
      setReturns(next);
      setCap(String(next.horse_daily_chip_cap));
      setFailed(null);
      setFailures(0);
    } catch (error) {
      reportError(error, 'DiamondSpinReturns.read', { clubId });
      if (live.current && mine === read.current) {
        setFailed(error instanceof Error ? error.message : 'The Returns Could Not Be Read');
        setFailures((n) => n + 1);
      }
    }
  }, [clubId, days, live]);
  useEffect(() => {
    void load();
  }, [load]);
  useAutoSettle(failures > 0 && failures < 5, failures, async () => {
    await load();
    return true;
  });

  const saveCap = async () => {
    const amount = Number(cap);
    if (!clubId || cap.trim() === '' || !Number.isFinite(amount) || amount < 0) {
      toast.error('Choose A Chip Amount From 0 To 100,000');
      return;
    }
    setSaving(true);
    try {
      const kept = await DiamondSpinReturnsService.setHorseCap(clubId, amount);
      if (!live.current) return;
      setCap(String(kept));
      toast.success('The Horse Limit Is Saved');
    } catch (error) {
      reportError(error, 'DiamondSpinReturns.cap', { clubId });
      if (live.current)
        toast.error(error instanceof Error ? error.message : 'The Horse Limit Was Not Saved');
    } finally {
      if (live.current) setSaving(false);
    }
  };

  // The panel arrives with wheel contract 7. Until the release reads 7 this page is
  // exactly what it was, and a read that failed is tried again by itself.
  if (!returns || returns.contract_version < 7) return null;

  const inBook = returns.rows.filter((r) => r.book === book);
  const total = sumReturns(inBook, () => 'all').get('all') ?? {
    collected: 0,
    paid: 0,
    extra: 0,
    rounds: 0,
  };
  const byGame = sumReturns(inBook, (r) => r.component);
  const byDay = sumReturns(
    inBook.filter((r) => game === 'all' || r.component === game),
    (r) => r.day
  );
  const spins = byGame.get('wheel')?.rounds ?? 0;
  const back = returnShare(total);
  const window = days === 1 ? 'Today' : `Last ${days} Days`;
  const surplus = returns.pool.reduce((sum, p) => sum + p.surplus, 0);
  return (
    <>
      <OpsCase
        eyebrow="Diamond Spins"
        title="Returns"
        titleId="spin-returns-title"
        pill={window}
        data-spin-returns=""
      >
        <Pick
          label="Whose Spins"
          options={RETURNS_BOOKS}
          value={book}
          word={(b) => BOOK_WORD[b]}
          onPick={setBook}
        />
        <Pick
          label="How Many Days"
          options={DAY_CHOICES}
          value={days}
          word={(d) => (d === 1 ? 'Today' : `${d} Days`)}
          onPick={setDays}
        />
        <p className="arena-ops-copy">{BOOK_NOTE[book]}</p>
        <OpsReadings label={`${BOOK_WORD[book]}, ${window}`}>
          <OpsReading label="Collected" value={chips(total.collected)} meta="Chips Taken In" />
          <OpsReading label="Paid" value={chips(total.paid)} ink="blue" meta="Chips Paid Out" />
          <OpsReading
            label="Returned"
            value={share(back)}
            ink={shareInk(back)}
            meta="Paid Against Collected"
          />
          <OpsReading
            label="Spins"
            value={spins.toLocaleString()}
            meta={`Pool Added ${chips(total.extra)}`}
          />
        </OpsReadings>
        {failed ? (
          <p className="arena-ops-copy" role="status">
            {failed}
          </p>
        ) : null}
        <OpsTable label="Returns By Game" head={['Game', 'Collected', 'Paid', 'Returned']}>
          {RETURNS_COMPONENTS.map((g) => {
            const t = byGame.get(g) ?? { collected: 0, paid: 0, extra: 0, rounds: 0 };
            const s = returnShare(t);
            return (
              <OpsTableRow key={g}>
                <OpsCell meta={`${t.rounds.toLocaleString()} ${g === 'wheel' ? 'Spins' : 'Games'}`}>
                  {GAME_WORD[g]}
                </OpsCell>
                <OpsCell>{chips(t.collected)}</OpsCell>
                <OpsCell>{chips(t.paid)}</OpsCell>
                <OpsCell ink={shareInk(s)}>{share(s)}</OpsCell>
              </OpsTableRow>
            );
          })}
        </OpsTable>
        <Pick
          label="Which Game, Day By Day"
          options={['all', ...RETURNS_COMPONENTS] as const}
          value={game}
          word={(g) => (g === 'all' ? 'Every Game' : GAME_WORD[g].replace('Diamond ', ''))}
          onPick={setGame}
        />
        {byDay.size === 0 ? (
          <p className="arena-ops-copy">Nothing In This Book For These Days.</p>
        ) : (
          <OpsTable
            label={`${game === 'all' ? 'Every Game' : GAME_WORD[game]}, Day By Day`}
            head={['Day', 'Collected', 'Paid', 'Returned']}
          >
            {[...byDay.entries()]
              .sort(([a], [b]) => (a < b ? 1 : -1))
              .map(([day, t]) => {
                const s = returnShare(t);
                return (
                  <OpsTableRow key={day}>
                    <OpsCell>{dayWord(day, returns.today)}</OpsCell>
                    <OpsCell>{chips(t.collected)}</OpsCell>
                    <OpsCell>{chips(t.paid)}</OpsCell>
                    <OpsCell ink={shareInk(s)}>{share(s)}</OpsCell>
                  </OpsTableRow>
                );
              })}
          </OpsTable>
        )}
        <p className="arena-ops-copy">
          Every Entry Is Shared Between The Wheel And The Four Games The Way The Prize Table Shares
          It. A Few Big Wins Can Put A Day Over 100 Percent. Over Many Spins The Book Comes Back
          Under It.
        </p>
      </OpsCase>
      <OpsCase
        eyebrow="Paid Spins Only"
        title="The Prize Pool"
        pill={surplus > 0 ? 'Building' : 'Empty'}
        pillInk={surplus > 0 ? 'blue' : 'muted'}
        plates={{
          primary: {
            label: saving ? 'Saving' : 'Save The Horse Limit',
            onClick: () => void saveCap(),
            disabled: saving,
          },
        }}
      >
        <p className="arena-ops-copy">
          What Each Game Has Taken In And Not Paid Or Promised. At Most Half Of It Lifts A Win Above
          20x, Up To 50x. An Empty Pool Adds Nothing.
        </p>
        <OpsReadings label="The Prize Pool">
          {RETURNS_COMPONENTS.filter((g) => g !== 'wheel').map((g) => {
            const p = returns.pool.find((row) => row.component === g);
            return (
              <OpsReading
                key={g}
                label={GAME_WORD[g]}
                value={chips(p?.surplus ?? 0)}
                ink={(p?.surplus ?? 0) < 0 ? 'red' : 'silver'}
                meta={`Added To Wins ${chips(p?.top_ups_paid ?? 0)}`}
              />
            );
          })}
        </OpsReadings>
        <OpsFields>
          <OpsField
            label="Horse Limit (Chips A Day)"
            mode="decimal"
            value={cap}
            onChange={setCap}
            hint="Once The Horses Here Have Been Paid This Much In A Day They Stop Spinning Until Tomorrow. A Prize Already Won Is Always Paid."
          />
        </OpsFields>
      </OpsCase>
    </>
  );
}
