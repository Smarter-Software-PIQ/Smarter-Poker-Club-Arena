import '../wallet/PromoPlayThroughProgress.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { useAuthUser } from '../../hooks/useAuthUser';
import { useRequestedPromoRead } from '../../hooks/useRequestedPromoRead';
import {
  readPromoStatement,
  collectStatement,
  statementCsv,
  statementFields,
  sectionNotes,
  statementSections,
  type StatementPage,
  type StatementRequest,
  type StatementSection,
  type StatementLine,
} from '../../services/PromoStatementService';
import { downloadCsv } from '../../utils/downloadCsv';
import { isUUID } from '../../utils/clubIdResolver';
import { enumToTitleCase } from '../../utils/titleCase';
import './PromoStatement.css';

type Props = { clubId: string; userId: string; revision: number };
const initial: StatementRequest = { section: 'grants', asOf: null, page: 0 };
function when(at: string) {
  return new Date(at).toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';
}
function gameLink(row: StatementLine) {
  if (row.tournament && isUUID(row.tournament)) return '/tournaments/' + row.tournament;
  if (['cash_rake', 'cash_play'].includes(row.kind) && row.ref && isUUID(row.ref))
    return '/share/hand/' + row.ref;
  return null;
}

export function PromoStatement(props: Props) {
  const { user } = useAuthUser();
  if (!user?.id) return null;
  return (
    <StatementBody
      key={JSON.stringify([user.id, props.clubId, props.userId, props.revision])}
      {...props}
    />
  );
}

function StatementBody({ clubId, userId }: Props) {
  const inRouter = useInRouterContext();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const [statement, setStatement] = useState<StatementPage[] | null>(null);
  const preparingRef = useRef<AbortController | null>(null);
  const active = useRef<StatementPage | null>(null);
  const printFrame = useRef<HTMLIFrameElement | null>(null);
  const read = useCallback(
    (input: StatementRequest, signal: AbortSignal) =>
      readPromoStatement(clubId, userId, input, signal),
    [clubId, userId]
  );
  const { result, request } = useRequestedPromoRead(
    JSON.stringify([clubId, userId, open]),
    read,
    'PromoStatement.read'
  );
  useEffect(() => {
    if (open && !result) void request(initial);
  }, [open, result, request]);
  const page = result?.loading ? null : result?.value;
  useEffect(() => {
    setStatement(null);
    setPreparing(false);
    active.current = page ?? null;
    return () => {
      preparingRef.current?.abort();
      preparingRef.current = null;
      active.current = null;
      printFrame.current?.remove();
    };
  }, [page]);
  const show = (input: StatementRequest) => {
    setError('');
    void request(input);
  };
  const select = (section: StatementSection) => {
    if (date > new Date().toISOString().slice(0, 10)) {
      setError('Choose Today Or An Earlier Date.');
      return;
    }
    const asOf = date ? new Date(date + 'T23:59:59.999Z') : null;
    if (asOf && !Number.isFinite(asOf.getTime())) {
      setError('Choose A Valid Statement Date.');
      return;
    }
    show({
      section,
      asOf: asOf && asOf.getTime() < Date.now() ? asOf.toISOString() : null,
      page: 0,
    });
  };
  const prepare = async (data: StatementPage) => {
    if (preparingRef.current) return;
    const controller = new AbortController();
    preparingRef.current = controller;
    setPreparing(true);
    setError('');
    try {
      const pages = await collectStatement(read, result?.input.asOf ?? null, controller.signal);
      if (controller.signal.aborted || active.current !== data) return;
      if (pages.some((p) => p.rows.length > 0)) setStatement(pages);
      else setError('No Statement Entries For This Period.');
    } catch (e) {
      if (!controller.signal.aborted)
        setError(
          e instanceof RangeError
            ? 'Large Statement. Save Individual Pages Instead.'
            : 'Statement Unavailable. Try Again.'
        );
    } finally {
      if (preparingRef.current === controller) {
        preparingRef.current = null;
        setPreparing(false);
      }
    }
  };
  const csv = async (data: StatementPage, pages?: StatementPage[]) => {
    setError('');
    const current = () => active.current === data;
    try {
      const ok = await downloadCsv(
        pages
          ? 'promo-statement-' + pages[0].as_of.slice(0, 10) + '.csv'
          : 'promo-' +
              data.section +
              '-' +
              data.as_of.slice(0, 10) +
              '-page-' +
              (data.page + 1) +
              '.csv',
        statementCsv(pages ?? data, clubId, userId),
        current
      );
      if (!ok && current()) setError('The CSV Could Not Be Saved.');
    } catch {
      if (current()) setError('The CSV Could Not Be Saved.');
    }
  };
  const print = (pages: StatementPage[]) => {
    setError('');
    printFrame.current?.remove();
    const frame = document.createElement('iframe');
    printFrame.current = frame;
    frame.title = 'Promo Statement';
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;width:0;height:0;border:0';
    document.body.appendChild(frame);
    try {
      const doc = frame.contentDocument;
      const target = frame.contentWindow;
      if (!doc || !target) throw new Error('Print Unavailable');
      doc.title = frame.title;
      doc.body.style.cssText = 'font:12px/1.5 sans-serif;overflow-wrap:anywhere';
      const line = (tag: string, copy: string) => {
        const el = doc.createElement(tag);
        el.textContent = copy;
        doc.body.appendChild(el);
      };
      for (const data of pages) {
        line('h1', statementSections[data.section] + ' / Page ' + (data.page + 1));
        line('p', 'Club ' + clubId + ' / Member ' + userId + ' / ' + when(data.as_of));
        line('p', sectionNotes[data.section]);
        for (const row of data.rows) {
          line(
            'h3',
            [when(row.at), enumToTitleCase(row.kind), enumToTitleCase(row.state)]
              .filter(Boolean)
              .join(' / ')
          );
          line(
            'p',
            statementFields(row, data.section)
              .map((field) => field.join(' '))
              .join(' | ')
          );
        }
      }
      target.addEventListener('afterprint', () => frame.remove(), { once: true });
      target.focus();
      target.print();
    } catch {
      frame.remove();
      setError('Print Is Unavailable. Use CSV Instead.');
    }
  };
  return (
    <div className="promo-statement">
      <button
        type="button"
        className="promo-progress__retry"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setDate('');
          setError('');
        }}
      >
        {open ? 'Close Promo History' : 'View Promo History'}
      </button>

      {open && result?.loading && <p role="status">Reading Promo History...</p>}
      {open && result?.error && (
        <p role="status">
          Statement Unavailable.{' '}
          <button type="button" onClick={() => show(result.input)}>
            Retry
          </button>
        </p>
      )}
      {open && page && (
        <>
          <div className="arena-switch promo-statement__actions">
            {(Object.keys(statementSections) as StatementSection[])
              .filter(
                (s) => (s !== 'audit' || page.audit) && (s !== 'withdrawals' || page.withdrawals)
              )
              .map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={s === page.section}
                  onClick={() => select(s)}
                >
                  {statementSections[s]}
                </button>
              ))}
          </div>
          <div className="promo-statement__actions">
            <label>
              Through Date (UTC){' '}
              <input
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  setStatement(null);
                }}
              />
            </label>
            <button
              type="button"
              className="promo-progress__retry"
              onClick={() => select(page.section)}
            >
              Apply Date
            </button>
            <button
              type="button"
              className="promo-progress__retry"
              onClick={() => {
                setDate('');
                show({ ...initial, section: page.section });
              }}
            >
              Latest
            </button>
          </div>
          <strong>
            {statementSections[page.section]} · {when(page.as_of)}
          </strong>
          <p>{sectionNotes[page.section]}</p>
          {page.section !== 'audit' && (
            <div className="arena-switch promo-statement__actions">
              {statement ? (
                <>
                  <button type="button" onClick={() => void csv(page, statement)}>
                    Statement CSV
                  </button>
                  <button type="button" onClick={() => print(statement)}>
                    Print / Save Statement As PDF
                  </button>
                </>
              ) : (
                <button type="button" disabled={preparing} onClick={() => void prepare(page)}>
                  {preparing ? 'Preparing Statement...' : 'Prepare Combined Statement'}
                </button>
              )}
            </div>
          )}
          {page.rows.length === 0 ? (
            <p role="status">No Entries For This Period.</p>
          ) : (
            <>
              <div className="arena-switch promo-statement__actions">
                <button type="button" onClick={() => void csv(page)}>
                  Page CSV
                </button>
                <button type="button" onClick={() => print([page])}>
                  Print / Save Page As PDF
                </button>
              </div>
              <ol>
                {page.rows.map((row, i) => {
                  const fields = statementFields(row, page.section);
                  const link = gameLink(row);
                  return (
                    <li key={i}>
                      <details>
                        <summary>
                          <span>
                            {enumToTitleCase(row.kind)} · {fields[0]?.[1]}
                          </span>
                          <small>
                            {when(row.at)} {enumToTitleCase(row.state)}
                          </small>
                        </summary>
                        <dl>
                          {fields.map(([label, value]) => (
                            <div key={label}>
                              <dt>{label}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                        {inRouter && link && <Link to={link}>View Game</Link>}
                      </details>
                    </li>
                  );
                })}
              </ol>
            </>
          )}
          <div className="promo-statement__actions">
            <button
              className="promo-progress__retry"
              type="button"
              disabled={!page.page}
              onClick={() => show({ section: page.section, asOf: page.as_of, page: page.page - 1 })}
            >
              Previous
            </button>
            <span>Page {page.page + 1}</span>
            <button
              className="promo-progress__retry"
              type="button"
              disabled={!page.more}
              onClick={() => show({ section: page.section, asOf: page.as_of, page: page.page + 1 })}
            >
              Next
            </button>
          </div>
        </>
      )}
      {open && error && <p role="alert">{error}</p>}
    </div>
  );
}
