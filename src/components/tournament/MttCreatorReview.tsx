import { useEffect, useRef, useState } from 'react';
import { useUserStore } from '../../stores/useUserStore';
import { supabase } from '../../lib/supabase';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import { localStartProblem, readCreatorVersion, VERSION_BYTES } from '../../lib/mttCreatorVersions';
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
  entryWindow: number;
  recurring: boolean;
  fee: number;
  issue?: string | null;
};

async function inspectSchedule(
  club: string,
  union: string | undefined,
  name: string,
  start: string,
  recurring: boolean,
  signal: AbortSignal
) {
  const id = await resolveClubUUID(club, signal);
  if (!id) throw new Error('Missing Club');
  const messages: string[] = [];
  if (start) {
    let query = supabase
      .from('tournaments')
      .select('name')
      .in('status', ['ANNOUNCED', 'REGISTERING', 'RUNNING'])
      .eq('start_time', new Date(start).toISOString());
    query = union ? query.eq('union_id', union) : query.eq('club_id', id);
    const { data, error } = await query.limit(100).abortSignal(signal);
    if (error || !data) throw error || new Error('Missing Schedule');
    if (data.some((row) => row.name?.trim().toLowerCase() === name.toLowerCase()))
      messages.push('A Tournament With This Name Already Has This Start Time.');
    else if (data.length) messages.push('Other Tournaments Start At This Time.');
  }
  if (recurring) {
    let query = supabase
      .from('tournament_schedules')
      .select('id')
      .eq('active', true)
      .eq('name', name);
    query = union ? query.eq('union_id', union) : query.eq('club_id', id);
    const { data, error } = await query.limit(1).abortSignal(signal);
    if (error || !data) throw error || new Error('Missing Recurrence');
    if (data.length)
      messages.push(
        'An Active Schedule Uses This Name. Compare Its Days And Times Before Creating Another.'
      );
  }
  return messages.join(' ');
}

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
  const problem = localStartProblem(start);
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
    if (!name || (!start && !recurring) || problem) return;
    const c = new AbortController();
    setChecking(true);
    const timer = window.setTimeout(() => {
      void runWithRequestDeadline(
        (signal) => inspectSchedule(club, union, name, start, recurring, signal),
        { signal: c.signal }
      )
        .then(
          (note) => {
            if (!c.signal.aborted) setWarning(note);
          },
          () => {
            if (!c.signal.aborted)
              setWarning('Schedule Check Unavailable. Verify The Schedule Before Publishing.');
          }
        )
        .finally(() => {
          if (!c.signal.aborted) setChecking(false);
        });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      c.abort();
    };
  }, [club, union, name, start, recurring, problem]);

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
  function save(download: boolean) {
    try {
      const raw = version();
      decode(raw);
      if (download) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
        link.download = 'tournament-template.json';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
        setMessage('Template Download Requested.');
        return;
      }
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
              {entryWindow > 0
                ? 'Late Registration Through Level ' + entryWindow
                : 'No Late Registration'}
            </p>
            {issue && <p role="alert">{issue}</p>}
            <p>
              Versions Stay On This Device For This Account. Restore A Copy Into The Form To Review
              Before Creating. Use The Same Club, Creator And Time Zone When Importing.
            </p>
            {!owner ? (
              <p>Sign In To Manage Versions.</p>
            ) : (
              <fieldset disabled={busy || working}>
                <button type="button" onClick={() => save(false)}>
                  Save Version
                </button>
                <button type="button" onClick={() => save(true)}>
                  Export Template
                </button>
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
