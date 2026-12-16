import { MttFileDownload } from './MttFileDownload';
import { useEffect, useRef, useState } from 'react';
import { useUserStore } from '../../stores/useUserStore';
import { inspectSchedule, type ScheduleCheck } from '../../utils/mttScheduleReview';
import { resolveClubUUID } from '../../utils/clubIdResolver';

import {
  registrationDeadlineProblem,
  localStartProblem,
  readCreatorVersion,
  VERSION_BYTES,
} from '../../lib/mttCreatorVersions';
import { artworkPreview, type MttArtworkDraft } from '../../lib/mttArtworkDraft';
import { MttArtwork, artworkImage, MTT_THEMES } from './MttArtwork';
import styles from './MttCreatorReview.module.css';

type Draft = {
  name: string;
  buyIn: string | number;
  startingChips: string | number;
  mttArtwork: MttArtworkDraft;
};
type Props<T extends Draft> = {
  draft: T;
  club: string;
  union?: string;
  surface: string;
  start: string;
  busy: boolean;
  preview: ReturnType<typeof artworkPreview>;
  restore: (draft: T) => void;
  levels: number;
  entryWindow: number | string;
  schedule?: ScheduleCheck['schedule'];
  scheduleOnly?: boolean;
  recurring: boolean;
  fee: number;
  issue?: string | null;
};

export function MttCreatorReview<T extends Draft>(props: Props<T>) {
  const owner = useUserStore((s) => s.user?.id);
  const scope = JSON.stringify([
    props.surface,
    props.club,
    props.union || null,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  ]);
  return (
    <ScopedReview key={JSON.stringify([scope, owner])} {...props} scope={scope} owner={owner} />
  );
}

function ScopedReview<T extends Draft>({
  owner,
  scope,
  draft,
  club,
  union,
  start,
  busy,
  preview,
  restore,
  levels,
  entryWindow,
  schedule,
  scheduleOnly,
  recurring,
  fee,
  issue,
}: Props<T> & { owner?: string | null; scope: string }) {
  const key = 'mtt:versions:' + JSON.stringify([owner, scope]);
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [warning, setWarning] = useState('');
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [pending, setPending] = useState<T | null>(null);
  const [selected, setSelected] = useState('');
  const [working, setWorking] = useState(false);
  const [resolved, setResolved] = useState('');
  const active = useRef(false);
  const locked = useRef(false);
  const name = draft.name.trim();
  const problem = localStartProblem(start) || registrationDeadlineProblem(entryWindow);
  const verification = JSON.stringify({ name, start: scheduleOnly ? '' : start, schedule });
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    if (!open || !owner) return;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(saved) || saved.some((item) => typeof item !== 'string'))
        throw new Error();
      setHistory(saved);
    } catch {
      setMessage('Could Not Read Version History On This Device.');
    }
    const c = new AbortController();
    void resolveClubUUID(club, c.signal).then(
      (id) => {
        if (!c.signal.aborted) setResolved(id);
      },
      () => {
        if (!c.signal.aborted) setMessage('Could Not Verify The Club.');
      }
    );
    return () => c.abort();
  }, [open, owner, key, club]);

  useEffect(() => {
    setWarning('');
    setChecking(false);
    if (!name || problem || busy) return;
    const c = new AbortController();
    setChecking(true);
    const timer = window.setTimeout(() => {
      void inspectSchedule(club, union, JSON.parse(verification), c.signal)
        .then((note) => {
          if (!c.signal.aborted) setWarning(note);
        })
        .finally(() => {
          if (!c.signal.aborted) setChecking(false);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      c.abort();
    };
  }, [club, union, name, verification, problem, busy]);

  function decode(raw: string) {
    const value = readCreatorVersion(raw, scope, draft);
    const art = value.mttArtwork;
    if (art.theme && !MTT_THEMES.some((t) => t.id === art.theme))
      throw new Error('Choose An Available Artwork Theme.');
    for (const src of [art.imageUrl, art.logoUrl, art.sponsorUrl]) {
      if (src && !artworkImage({ club_id: resolved }, src))
        throw new Error('Use Artwork Uploaded For This Club.');
    }
    return value;
  }
  const version = () =>
    JSON.stringify({ version: 1, scope, saved: new Date().toISOString(), draft });
  function save() {
    try {
      const raw = version();
      decode(raw);
      const previous: unknown = JSON.parse(localStorage.getItem(key) || '[]');
      if (!Array.isArray(previous) || previous.some((item) => typeof item !== 'string'))
        throw new Error();
      const next = [raw, ...previous];
      localStorage.setItem(key, JSON.stringify(next));
      setHistory(next);
      setSelected('0');
      setPending(null);
      setMessage('Version Saved On This Device.');
    } catch (e) {
      setMessage(e instanceof Error && e.message ? e.message : 'Could Not Save This Version.');
    }
  }
  async function stage(input: File | string) {
    if (locked.current || busy) return;
    locked.current = true;
    setWorking(true);
    setMessage('');
    setPending(null);
    try {
      if (typeof input !== 'string' && input.size > VERSION_BYTES) throw new Error();
      const raw = typeof input === 'string' ? input : await input.text();
      if (active.current) setPending(decode(raw));
    } catch {
      if (active.current)
        setMessage('Cannot Load This Version. Check The File, Club, Creator, Game And Time Zone.');
    } finally {
      locked.current = false;
      if (active.current) setWorking(false);
    }
  }
  return (
    <div className={styles.review}>
      {(problem || warning || checking) && (
        <p role="status">{problem || warning || 'Checking Schedule…'}</p>
      )}
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Preview As Player And Template Versions</summary>
        {open && (
          <>
            <MttArtwork
              tournament={{ ...preview, club_id: resolved || club, mtt_artwork: draft.mttArtwork }}
              variant="card"
            />
            <p>
              {start && !problem
                ? new Date(start).toLocaleString() +
                  ' · ' +
                  Intl.DateTimeFormat().resolvedOptions().timeZone
                : recurring
                  ? 'Recurring Schedule'
                  : 'No Scheduled Start'}
            </p>
            <p>
              Entry {Number(draft.buyIn).toLocaleString()} · Fee Included {fee.toLocaleString()} ·
              Stack {Number(draft.startingChips).toLocaleString()} · {levels} Levels ·{' '}
              {Number(entryWindow) > 0
                ? 'Late Registration Through Level ' + entryWindow
                : 'Registration Closes At The Start'}
            </p>
            {recurring && (
              <p>
                Timed Repeats Are Compared Over The Next 62 Days. Existing Schedules Use Their Saved
                Time Zones.
              </p>
            )}
            {Number(entryWindow) > levels && levels > 0 && (
              <p role="alert">
                The Registration Cutoff Exceeds The Published Blind Levels. Check The Last Level
                Before Publishing.
              </p>
            )}
            {issue && <p role="alert">{issue}</p>}
            <p>
              Versions Stay On This Device For This Account. Restore A Copy Into The Form To Review
              Before Creating. Use The Same Club, Creator And Time Zone When Importing.
            </p>
            {!owner ? (
              <p>Sign In To Manage Versions.</p>
            ) : (
              <fieldset disabled={busy || working}>
                <button type="button" onClick={save}>
                  Save Version
                </button>
                <MttFileDownload
                  key={JSON.stringify(draft)}
                  filename="tournament-template.json"
                  file={() => {
                    const raw = version();
                    decode(raw);
                    return new Blob([raw], { type: 'application/json' });
                  }}
                >
                  Export Template
                </MttFileDownload>
                <label>
                  Import Template
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (file) void stage(file);
                    }}
                  />
                </label>
                {!!history.length && (
                  <>
                    <label>
                      Version History
                      <select
                        value={selected}
                        onChange={(e) => {
                          setSelected(e.target.value);
                          setPending(null);
                        }}
                      >
                        <option value="">Choose A Version</option>
                        {history.map((raw, i) => {
                          let label = 'Unreadable Version';
                          try {
                            const v = JSON.parse(raw);
                            label =
                              String(v.draft.name) + ' · ' + new Date(v.saved).toLocaleString();
                          } catch {
                            /* Keep a corrupt version visible without applying it. */
                          }
                          return (
                            <option key={history.length - i} value={i}>
                              V{history.length - i} · {label}
                            </option>
                          );
                        })}
                      </select>
                    </label>
                    <button
                      type="button"
                      disabled={!selected}
                      onClick={() => void stage(history[Number(selected)])}
                    >
                      Review Version
                    </button>
                  </>
                )}
                {pending && (
                  <div>
                    <p>
                      Replace The Current Draft With {pending.name}? Entry {pending.buyIn} · Stack{' '}
                      {pending.startingChips}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        try {
                          restore(pending);
                          setPending(null);
                          setMessage('Copy Loaded. Check Start Times And Settings.');
                        } catch (e) {
                          setMessage(
                            e instanceof Error ? e.message : 'Could Not Restore This Draft.'
                          );
                        }
                      }}
                    >
                      Restore As Copy
                    </button>
                    <button type="button" onClick={() => setPending(null)}>
                      Keep Current Draft
                    </button>
                  </div>
                )}
                {message && <p role="status">{message}</p>}
              </fieldset>
            )}
          </>
        )}
      </details>
    </div>
  );
}
