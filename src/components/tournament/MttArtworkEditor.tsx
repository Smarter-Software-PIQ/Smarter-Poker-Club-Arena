import { useEffect, useRef, useState } from 'react';
import { MttArtwork, MTT_THEMES } from '@/components/tournament/MttArtwork';
import { artworkDraft, artworkPreview, type MttArtworkDraft } from '../../lib/mttArtworkDraft';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { uploadClubBannerImage, validateClubBanner } from '../../services/ClubBannerService';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import type { TournamentScheduleRow } from '../../services/TournamentScheduleService';
import './MttArtworkEditor.css';

type EventRow = { club_id: string; name: string; id?: string; mtt_artwork?: unknown };
type Props = {
  tournament: EventRow;
  value: MttArtworkDraft;
  onChange: (next: MttArtworkDraft) => void;
  onBusy: (busy: boolean) => void;
  disabled?: boolean;
  series?: boolean;
};

async function prepareImage(file: File) {
  validateClubBanner(file);
  const source = await createImageBitmap(file);
  try {
    if (source.width < 480 || source.height < 200 || source.width * source.height > 24000000)
      throw new Error('Use an image at least 480 × 200 and up to 24 megapixels.');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1920 / source.width, 1280 / source.height);
    canvas.width = Math.round(source.width * scale);
    canvas.height = Math.round(source.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image conversion unavailable.');
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const out = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 0.9)
    );
    if (!out) throw new Error('Unable to prepare this image.');
    return new File([out], 'artwork.webp', { type: out.type });
  } finally {
    source.close();
  }
}

export function MttArtworkEditor({ tournament, value, onChange, onBusy, disabled, series }: Props) {
  const [opened, setOpened] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [consent, setConsent] = useState(false);
  const generation = useRef(0);
  const club = tournament.club_id;
  // The route may contain a club code or slug. Storage always uses the UUID.
  // Never infer ownership from a URL supplied by a template.
  const [resolved, setResolved] = useState<{ club: string; id: string } | null>(null);
  const previewClub = resolved?.club === club ? resolved.id : club;
  useEffect(() => {
    if (!opened || !value.imageUrl || !club || resolved?.club === club) return;
    const controller = new AbortController();
    void resolveClubUUID(club, controller.signal).then(
      (id) => {
        if (!controller.signal.aborted && /^[a-f0-9-]{36}$/i.test(id)) setResolved({ club, id });
      },
      () => {
        if (!controller.signal.aborted) setError('Unable to verify the club for this preview.');
      }
    );
    return () => controller.abort();
  }, [opened, club, value.imageUrl, resolved]);
  useEffect(
    () => () => {
      generation.current++;
      onBusy(false);
    },
    [club, onBusy]
  );
  async function upload(file: File) {
    if (!club || !consent || busy || disabled) return;
    const request = ++generation.current;
    setBusy(true);
    onBusy(true);
    setError('');
    try {
      const clubId = await resolveClubUUID(club);
      if (!clubId || !/^[a-f0-9-]{36}$/i.test(clubId))
        throw new Error('Unable to verify the club.');
      const image = await prepareImage(file);
      if (request !== generation.current) return;
      const imageUrl = await uploadClubBannerImage(clubId, image);
      if (request === generation.current) {
        setResolved({ club, id: clubId });
        onChange(artworkDraft({ imageUrl, includeGuarantee: value.includeGuarantee }));
      }
    } catch (e) {
      if (request === generation.current)
        setError(
          e instanceof Error ? e.message : 'Upload Failed. Your Prior Selection Is Unchanged.'
        );
    } finally {
      if (request === generation.current) {
        setBusy(false);
        onBusy(false);
      }
    }
  }
  const options = MTT_THEMES.filter((theme) =>
    theme.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  const preview = { ...tournament, club_id: previewClub, mtt_artwork: value };
  return (
    <details className="mtt-designer" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>
        Artwork ·{' '}
        {value.imageUrl
          ? 'Custom Upload'
          : MTT_THEMES.find((t) => t.id === value.theme)?.name || 'Automatic'}
      </summary>
      {opened && (
        <div className="mtt-designer__body">
          <fieldset disabled={busy || disabled}>
            <legend>Card Settings</legend>
            <p>
              {series
                ? 'Applies To New Occurrences. Existing Events Keep Their Artwork.'
                : 'Applies To This Tournament.'}{' '}
              Edit The Name And Guarantee In Event Settings.
            </p>
            <label>
              <input
                type="checkbox"
                checked={!!value.includeGuarantee}
                onChange={(e) =>
                  onChange(artworkDraft({ ...value, includeGuarantee: e.target.checked }))
                }
              />{' '}
              Include Guarantee In Card Title
            </label>
            <button
              type="button"
              aria-pressed={!value.theme && !value.imageUrl}
              onClick={() => onChange(artworkDraft({ includeGuarantee: value.includeGuarantee }))}
            >
              Automatic Artwork
            </button>
            <input
              type="search"
              aria-label="Find Artwork"
              placeholder="Find Artwork"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.preventDefault();
              }}
            />
            <div className="mtt-designer__gallery">
              {options.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  aria-pressed={theme.id === value.theme}
                  onClick={() =>
                    onChange(
                      artworkDraft({ theme: theme.id, includeGuarantee: value.includeGuarantee })
                    )
                  }
                >
                  <img loading="lazy" src={theme.src} alt="" />
                  {theme.name}
                </button>
              ))}
            </div>
            {!options.length && <p>No Matching Designs.</p>}
            <label>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />{' '}
              I Have Permission To Upload This Artwork Publicly.
            </label>
            {consent && (
              <label>
                Upload JPG, PNG Or WebP · 2 MB Max
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void upload(file);
                  }}
                />
              </label>
            )}
            {busy && <p role="status">Preparing Artwork…</p>}
            {error && <p role="alert">{error}</p>}
          </fieldset>
          <div className="mtt-designer__preview">
            <strong>Live Preview</strong>
            {(['card', 'details', 'signup'] as const).map((variant) => (
              <div key={variant}>
                <small>
                  {
                    { card: 'Lobby Card', details: 'Tournament Details', signup: 'Sign Up' }[
                      variant
                    ]
                  }
                </small>
                <MttArtwork tournament={preview} variant={variant} />
              </div>
            ))}
          </div>
        </div>
      )}
    </details>
  );
}

export function MttArtworkEditButton({
  tournament,
  schedule,
  onSaved,
}: {
  onSaved?: (art: MttArtworkDraft) => void;
  tournament: EventRow & { id: string };
  schedule?: boolean;
}) {
  const [saved, setSaved] = useState(() => artworkDraft(tournament.mtt_artwork));
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const lock = useRef(false);
  async function save() {
    if (lock.current || busy) return;
    lock.current = true;
    setSaving(true);
    setMessage('');
    try {
      const params = { p_artwork: draft, p_expected: saved };
      const result = await runWithRequestDeadline((signal) =>
        schedule
          ? supabase
              .rpc('set_mtt_schedule_artwork', { ...params, p_schedule_id: tournament.id })
              .abortSignal(signal)
          : supabase
              .rpc('set_mtt_artwork', { ...params, p_tournament_id: tournament.id })
              .abortSignal(signal)
      );
      if (result.error || !result.data || typeof result.data !== 'object') throw new Error();
      const next = artworkDraft(result.data);
      setSaved(next);
      onSaved?.(next);
      setDraft(next);
      setMessage('Artwork Saved.');
    } catch {
      setMessage('Save Not Verified. Refresh To Check For Changes Or Expired Access.');
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  return (
    <div className="mtt-art-edit">
      <MttArtworkEditor
        tournament={tournament}
        value={draft}
        onChange={(value) => {
          setMessage('');
          setDraft(value);
        }}
        onBusy={setBusy}
        disabled={saving}
        series={schedule}
      />
      {JSON.stringify(saved) !== JSON.stringify(draft) && (
        <div>
          <button type="button" disabled={busy || saving} onClick={() => setDraft(saved)}>
            Discard
          </button>
          <button type="button" disabled={busy || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : schedule ? 'Save Future Artwork' : 'Save Artwork'}
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}

export function ScheduleArtwork({ row }: { row: TournamentScheduleRow }) {
  if (
    ['spin', 'sng', 'satellite', 'fixed_board'].includes(String(row.config?.type)) ||
    typeof row.config?.fixedBoard === 'string'
  )
    return null;
  return (
    <MttArtworkEditButton
      key={row.id}
      schedule
      tournament={{
        ...artworkPreview({ ...row.config, name: row.config?.name || row.name }, row.club_id),
        id: row.id,
      }}
    />
  );
}

/** Standalone owners have no union schedule page. Only fetch schedules on demand. */
export function ClubScheduleArtwork({ clubId }: { clubId: string }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<TournamentScheduleRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false);
    setRows(null);
    void runWithRequestDeadline(
      async (signal) => {
        const id = await resolveClubUUID(clubId, signal);
        if (!id) throw new Error('Missing club');
        const { data, error } = await supabase
          .from('tournament_schedules')
          .select('id, club_id, name, config, active')
          .eq('club_id', id)
          .is('union_id', null)
          .order('name')
          .abortSignal(signal);
        if (error || !data) throw new Error('Schedule read failed');
        return (data as TournamentScheduleRow[]).filter(
          (row) =>
            row.config &&
            !['spin', 'sng', 'satellite', 'fixed_board'].includes(String(row.config.type)) &&
            typeof row.config.fixedBoard !== 'string'
        );
      },
      { signal: controller.signal }
    ).then(
      (data) => {
        if (!controller.signal.aborted) setRows(data);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      }
    );
    return () => controller.abort();
  }, [clubId, open]);
  return (
    <details
      className="mtt-designer"
      onToggle={(e) => {
        if (e.target === e.currentTarget && e.currentTarget.open) setOpen(true);
      }}
    >
      <summary>Recurring Tournament Artwork</summary>
      {open && (
        <div style={{ padding: 12 }}>
          {failed ? (
            <p role="alert">Could Not Load Recurring Events. Refresh To Retry.</p>
          ) : rows === null ? (
            <p role="status">Loading Schedules…</p>
          ) : rows.length === 0 ? (
            <p>No Editable Recurring Tournaments.</p>
          ) : (
            rows.map((row) => (
              <div key={row.id}>
                <strong>
                  {row.name} · {row.active ? 'Active' : 'Off'}
                </strong>
                <ScheduleArtwork row={row} />
              </div>
            ))
          )}
        </div>
      )}
    </details>
  );
}
