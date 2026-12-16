import { useEffect, useRef, useState } from 'react';
import { IconTrophy } from '../icons/LobbyIcons';
import { MttArtwork } from './MttArtwork';
import type { BrandingScope } from '../../services/mttBranding';
import type { MttArtworkDraft } from '../../lib/mttArtworkDraft';
import { titleCase } from '../../utils/titleCase';
import {
  festivals,
  festivalChoices,
  saveFestival,
  FestivalRefusal,
  MAX_FESTIVAL_EVENTS,
  type Festival,
  type FestivalEvent,
} from '../../services/mttFestivals';
import '../lobby/ArenaWorkspace.css';
import './MttFestivalStudio.css';

type Props = { scope: BrandingScope; draft: MttArtworkDraft };
function dateLabel(value: string) {
  return new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });
}

export function MttFestivalStudio({ scope, draft }: Props) {
  return (
    <FestivalManager
      key={JSON.stringify([scope.clubId, scope.unionId])}
      scope={scope}
      draft={draft}
    />
  );
}

function FestivalManager({ scope, draft }: Props) {
  const [library, setLibrary] = useState<Festival[]>();
  const [row, setRow] = useState<Festival>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const reading = useRef<AbortController | null>(null);
  useEffect(() => () => reading.current?.abort(), []);
  function create() {
    setRow({
      ...scope,
      id: crypto.randomUUID(),
      version: '0',
      title: '',
      trophy: '',
      rules: '',
      art: { theme: 'champion' },
      events: [],
      unavailable: 0,
      published: false,
    });
  }
  async function load() {
    if (lock.current) return;
    lock.current = true;
    const controller = new AbortController();
    reading.current = controller;
    setBusy(true);
    setStatus('Checking Festival Records…');
    try {
      const items = await festivals(scope, controller.signal);
      if (controller.signal.aborted) return;
      setLibrary(items);
      const match = items.find((f) => f.id === row?.id);
      if (match) setRow(match);
      else if (!row || row.version !== '0') create();
      setStatus(
        pending
          ? match
            ? 'Review The Latest Saved Version Before Making Changes.'
            : 'No Matching Record Yet. The Same Festival ID Is Retained.'
          : ''
      );
      setPending(false);
    } catch {
      if (!controller.signal.aborted) {
        setLibrary(undefined);
        setStatus('Festival Records Unavailable. Check Owner Access And Reload.');
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function commit(item: Festival, action: 'save' | 'withdraw') {
    if (lock.current || pending) return;
    lock.current = true;
    setBusy(true);
    setStatus('Saving Festival…');
    try {
      const version = await saveFestival(item, action);
      const saved =
        action === 'withdraw'
          ? { ...item, version, published: false }
          : { ...item, version, unavailable: 0 };
      setRow(saved);
      setLibrary((old) => [saved, ...(old ?? []).filter((f) => f.id !== saved.id)]);
      setStatus(
        action === 'withdraw'
          ? 'Festival Withdrawn. Events Are Unchanged.'
          : saved.published
            ? 'Festival Published To Members.'
            : 'Festival Draft Saved.'
      );
    } catch (error) {
      if (error instanceof FestivalRefusal) setStatus(error.message);
      else {
        setPending(true);
        setStatus('Save Unconfirmed. Reload Festivals To Check The Stored Version.');
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const invalid =
    !row?.title.trim() || !row.trophy.trim() || !row.rules.trim() || !row.events.length;
  const stored = library?.find((f) => f.id === row?.id);
  function edit(patch: Partial<Festival>) {
    setStatus('');
    setRow((old) => old && { ...old, ...patch });
  }
  return (
    <div className="arena-workspace mtt-festivals">
      <details
        onToggle={(e) => {
          if (e.currentTarget.open && !library && !busy) void load();
        }}
      >
        <summary className="arena-ledger-row">
          <IconTrophy size={18} /> Tournament Festivals
        </summary>
        <section className="arena-case" aria-label="Tournament Festivals">
          <h2 className="arena-section-title">
            Series Manager <small>Owner Only</small>
          </h2>
          <div className="arena-switch">
            <button type="button" disabled={busy} onClick={() => void load()}>
              Reload Festivals
            </button>
            <button
              type="button"
              disabled={busy || pending || !library}
              onClick={() => {
                create();
                setStatus('');
              }}
            >
              New Festival
            </button>
          </div>
          {library && row && (
            <fieldset disabled={busy || pending}>
              <label>
                Saved Festivals
                <select
                  value={stored?.id ?? ''}
                  onChange={(e) => {
                    const selected = library.find((f) => f.id === e.target.value);
                    if (selected) {
                      setRow(selected);
                      setStatus('');
                    }
                  }}
                >
                  <option value="" disabled>
                    New Festival
                  </option>
                  {library.map((f) => (
                    <option key={f.id} value={f.id}>
                      {titleCase(f.title)} · {f.published ? 'Published' : 'Draft'} · v{f.version}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                Save Changes Before Switching Festivals. Publishing Groups Public Events Without
                Changing Cards, Entries Or Payouts.
              </p>
              <label>
                Series Name
                <input
                  type="text"
                  maxLength={80}
                  value={row.title}
                  onChange={(e) => edit({ title: e.target.value })}
                />
              </label>
              <label>
                Championship Trophy
                <input
                  type="text"
                  maxLength={80}
                  value={row.trophy}
                  onChange={(e) => edit({ trophy: e.target.value })}
                />
              </label>
              <label>
                Series Rules
                <textarea
                  rows={4}
                  maxLength={1000}
                  value={row.rules}
                  onChange={(e) => edit({ rules: e.target.value })}
                />
              </label>
              <p>
                Standings Count Wins, Then Top-Three Finishes. Ties Share A Place. The Trophy Is A
                Display Title.
              </p>
              <MttArtwork
                variant="card"
                tournament={{
                  id: row.id,
                  club_id: scope.clubId,
                  name: row.title,
                  mtt_artwork: row.art,
                }}
              >
                <strong>{titleCase(row.title) || 'Series Name'}</strong>
                <span>{titleCase(row.trophy) || 'Championship Trophy'}</span>
              </MttArtwork>
              <div className="arena-switch">
                <button
                  type="button"
                  disabled={!Object.keys(draft).length}
                  onClick={() => edit({ art: { ...draft } })}
                >
                  Use Studio Artwork And Logo
                </button>
              </div>
              <h3>
                Numbered Events · {row.events.length} / {MAX_FESTIVAL_EVENTS}
              </h3>
              <p>Choose Public Events From Any Schedule. Use The Arrows To Set Event Numbers.</p>
              {!!row.unavailable && (
                <p role="alert">
                  {row.unavailable} Unavailable. Saving Removes These Events And Renumbers The Rest.
                </p>
              )}
              {row.events.length > 0 && (
                <ol aria-label="Festival Lineup">
                  {row.events.map((event, index) => {
                    function move(delta: number) {
                      const events = [...row!.events];
                      events.splice(index, 1);
                      events.splice(index + delta, 0, event);
                      edit({ events });
                    }
                    return (
                      <li key={event.id} className="arena-ledger-row">
                        <strong>
                          #{index + 1} · {titleCase(event.name)}
                        </strong>
                        <small>{dateLabel(event.start)}</small>
                        <div className="arena-switch">
                          <button
                            type="button"
                            aria-label={'Move Event ' + (index + 1) + ' Up'}
                            disabled={index === 0}
                            onClick={() => move(-1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            aria-label={'Move Event ' + (index + 1) + ' Down'}
                            disabled={index === row.events.length - 1}
                            onClick={() => move(1)}
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            aria-label={'Remove Event ' + (index + 1)}
                            onClick={() =>
                              edit({ events: row.events.filter((e) => e.id !== event.id) })
                            }
                          >
                            Remove
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
              <Picker
                scope={scope}
                selected={row.events}
                add={(event) => edit({ events: [...row.events, event] })}
              />
              <div className="arena-switch">
                {stored?.published ? (
                  <button type="button" onClick={() => void commit(stored, 'withdraw')}>
                    Withdraw Festival
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={invalid}
                    onClick={() => void commit({ ...row, published: false }, 'save')}
                  >
                    Save Draft
                  </button>
                )}
                <button
                  type="button"
                  className="mtt-festivals__publish"
                  disabled={invalid}
                  onClick={() => void commit({ ...row, published: true }, 'save')}
                >
                  {stored?.published ? 'Publish Changes' : 'Publish Festival'}
                </button>
              </div>
              {stored?.published && (
                <p>
                  Withdrawing Hides The Published Festival And Discards Unsaved Edits. Its
                  Tournaments Continue.
                </p>
              )}
            </fieldset>
          )}
          <p role="status">{status}</p>
        </section>
      </details>
    </div>
  );
}

function Picker({
  scope,
  selected,
  add,
}: {
  scope: BrandingScope;
  selected: FestivalEvent[];
  add: (event: FestivalEvent) => void;
}) {
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [page, setPage] = useState(0);
  const [revision, reload] = useState(0);
  const [choices, setChoices] = useState<Awaited<ReturnType<typeof festivalChoices>> | null>();
  const { clubId, unionId } = scope;
  useEffect(() => {
    const ctrl = new AbortController();
    setChoices(undefined);
    void festivalChoices({ clubId, unionId }, month, page, ctrl.signal).then(
      (value) => {
        if (!ctrl.signal.aborted) setChoices(value);
      },
      () => {
        if (!ctrl.signal.aborted) setChoices(null);
      }
    );
    return () => ctrl.abort();
  }, [clubId, unionId, month, page, revision]);
  function shift(delta: number) {
    setPage(0);
    setMonth(new Date(month.getFullYear(), month.getMonth() + delta, 1));
  }
  return (
    <>
      <h3>{month.toLocaleString(undefined, { month: 'long', year: 'numeric' })}</h3>
      <div className="arena-switch">
        <button type="button" onClick={() => shift(-1)}>
          Previous Month
        </button>
        <button type="button" onClick={() => shift(1)}>
          Next Month
        </button>
      </div>
      {choices === undefined ? (
        <p role="status">Checking Events…</p>
      ) : choices === null ? (
        <div className="arena-switch">
          <button type="button" onClick={() => reload(revision + 1)}>
            Retry Event Schedule
          </button>
        </div>
      ) : (
        <>
          {!choices.rows.length ? (
            <p>No Public Events On This Page.</p>
          ) : (
            <ul aria-label="Available Events">
              {choices.rows.map((event) => {
                const added = selected.some((e) => e.id === event.id);
                return (
                  <li key={event.id} className="arena-ledger-row">
                    <strong>{titleCase(event.name)}</strong>
                    <small>{dateLabel(event.start)}</small>
                    <div className="arena-switch">
                      <button
                        type="button"
                        disabled={added || selected.length >= MAX_FESTIVAL_EVENTS}
                        onClick={() => add(event)}
                      >
                        {added ? 'Added' : 'Add Event'}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="arena-switch">
            {page > 0 && (
              <button type="button" onClick={() => setPage(page - 1)}>
                Previous Events
              </button>
            )}
            {choices.more && (
              <button type="button" onClick={() => setPage(page + 1)}>
                More Events
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}
