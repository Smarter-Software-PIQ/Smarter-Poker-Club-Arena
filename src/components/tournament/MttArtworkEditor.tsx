import { MttGalleryImage, type PreviewCatalog } from './MttGalleryImage';
import { seasonalDesigns, seasonalDesign, motionLayers } from './mttStyles';
import { featuredObjects, objectName } from './mttObjects';
import { useUserStore } from '../../stores/useUserStore';
import { mttTitle } from '../../utils/mttTitle';
import { useEffect, useRef, useState } from 'react';
import { MttArtwork, MTT_THEMES, resolveMttTheme } from '@/components/tournament/MttArtwork';
import {
  artworkAccents,
  controls,
  artworkDraft,
  artworkPreview,
  type MttArtworkDraft,
} from '../../lib/mttArtworkDraft';
import { resolveClubUUID } from '../../utils/clubIdResolver';
import { uploadClubBannerImage, validateClubBanner } from '../../services/ClubBannerService';
import { supabase } from '../../lib/supabase';
import { runWithRequestDeadline } from '../../utils/requestDeadline';
import type { TournamentScheduleRow } from '../../services/TournamentScheduleService';
import './MttArtworkEditor.css';
import { loadBranding, type BrandingItem } from '../../services/mttBranding';

type EventRow = { club_id: string; name: string; id?: string; mtt_artwork?: unknown };
type Props = {
  tournament: EventRow;
  value: MttArtworkDraft;
  onChange: (next: MttArtworkDraft) => void;
  onBusy: (busy: boolean) => void;
  disabled?: boolean;
  series?: boolean;
  libraryUnion?: string | null;
};

async function prepareImage(file: File, logo = false) {
  validateClubBanner(file);
  const source = await createImageBitmap(file);
  try {
    if (logo && (source.width < 96 || source.height < 96))
      throw Error('Choose A Logo At Least 96 × 96.');
    if (
      (!logo && (source.width < 480 || source.height < 200)) ||
      source.width * source.height > 24000000
    )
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

export function MttArtworkEditor({
  tournament,
  value,
  onChange,
  onBusy,
  disabled,
  series,
  libraryUnion,
}: Props) {
  const [opened, setOpened] = useState(false);
  const [catalog, setCatalog] = useState<PreviewCatalog | null>(null);
  useEffect(() => {
    if (!opened || catalog) return;
    let live = true;
    void import('./mttGalleryIndex')
      .then(({ thumbnails }) => {
        if (live) setCatalog(thumbnails);
      })
      .catch(() => {
        if (live) setCatalog({});
      });
    return () => {
      live = false;
    };
  }, [opened, catalog]);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [consent, setConsent] = useState(false);
  const viewer = useUserStore((state) => state.user?.id);
  const [category, setCategory] = useState('');
  const storageKey = 'mtt-library-v1:' + viewer + ':' + tournament.club_id;
  const [library, setLibrary] = useState<{ favorites: string[]; recent: string[] }>({
    favorites: [],
    recent: [],
  });
  useEffect(() => {
    try {
      const prefs = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (viewer && Array.isArray(prefs?.favorites) && Array.isArray(prefs?.recent)) {
        setLibrary(prefs);
        return;
      }
    } catch {
      setError('Artwork Preferences Unavailable.');
    }
    setLibrary({ favorites: [], recent: [] });
  }, [storageKey, viewer]);
  const store = (next: typeof library) => {
    setLibrary(next);
    if (!viewer) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      setError('Artwork Preferences Are Available Only In This Session.');
    }
  };
  const previewPanel = useRef<HTMLDivElement>(null);
  const [asset, setAsset] = useState<'imageUrl' | 'logoUrl' | 'sponsorUrl'>('imageUrl');
  const generation = useRef(0);
  const club = tournament.club_id;
  // The route may contain a club code or slug. Storage always uses the UUID.
  // Never infer ownership from a URL supplied by a template.
  const [resolved, setResolved] = useState<{ club: string; id: string } | null>(null);
  const previewClub = resolved?.club === club ? resolved.id : club;
  useEffect(() => {
    if (
      !opened ||
      !(value.imageUrl || value.logoUrl || value.sponsorUrl) ||
      !club ||
      resolved?.club === club
    )
      return;
    const controller = new AbortController();
    void resolveClubUUID(club, controller.signal).then(
      (id) => {
        if (!controller.signal.aborted && /^[a-f0-9-]{36}$/i.test(id)) setResolved({ club, id });
      },
      () => {
        if (!controller.signal.aborted) setError('Unable To Verify The Club For This Preview.');
      }
    );
    return () => controller.abort();
  }, [opened, club, value.imageUrl, value.logoUrl, value.sponsorUrl, resolved]);
  useEffect(
    () => () => {
      generation.current++;
      onBusy(false);
    },
    [club, onBusy, libraryUnion, viewer]
  );
  const [designs, setDesigns] = useState<BrandingItem[] | null>(null);
  useEffect(() => setDesigns(null), [viewer, club, libraryUnion]);
  async function openLibrary() {
    if (busy || disabled || !club || libraryUnion === undefined) return;
    const request = ++generation.current;
    setBusy(true);
    onBusy(true);
    setDesigns(null);
    setError('');
    try {
      const id = await resolveClubUUID(club);
      if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Club Unavailable');
      const snapshot = await loadBranding({ clubId: id, unionId: libraryUnion });
      if (generation.current === request) {
        setResolved({ club, id });
        setDesigns(
          snapshot.items.filter((item) => item.kind === 'design' || item.kind === 'default')
        );
      }
    } catch (e) {
      if (request === generation.current)
        setError(e instanceof Error ? e.message : 'Designs Unavailable.');
    } finally {
      if (request === generation.current) {
        setBusy(false);
        onBusy(false);
      }
    }
  }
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
      const image = await prepareImage(file, asset !== 'imageUrl');
      if (request !== generation.current) return;
      const imageUrl = await uploadClubBannerImage(clubId, image);
      if (request === generation.current) {
        setResolved({ club, id: clubId });
        onChange(artworkDraft({ ...value, [asset]: imageUrl }));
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
  const preview = { ...tournament, club_id: previewClub, mtt_artwork: value };
  const recommended = resolveMttTheme({ ...preview, mtt_artwork: {} });
  const options = MTT_THEMES.filter(
    (theme) =>
      !category ||
      (category === 'Favorites'
        ? library.favorites.includes(theme.id)
        : category === 'Recent'
          ? library.recent.includes(theme.id)
          : theme.category === category)
  ).filter((theme) =>
    (theme.category + ' ' + theme.name).toLowerCase().includes(search.trim().toLowerCase())
  );
  if (category === 'Recent')
    options.sort((a, b) => library.recent.indexOf(a.id) - library.recent.indexOf(b.id));
  const choose = (theme?: string) => {
    if (theme)
      store({
        ...library,
        recent: [theme, ...library.recent.filter((id) => id !== theme)].slice(0, 16),
      });
    onChange(artworkDraft({ ...value, imageUrl: undefined, theme }));
  };
  const favorite = value.theme ?? recommended.id;
  const isFavorite = library.favorites.includes(favorite);
  const warning =
    !value.includeGuarantee &&
    /\d[KM]\b/i.test(tournament.name) &&
    mttTitle(preview) !== mttTitle({ ...preview, mtt_artwork: { includeGuarantee: true } });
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
            {libraryUnion !== undefined && (
              <>
                <p>
                  Automatic Events Inherit The Current Organization Default At Creation. Load It To
                  Preview Or Customize.
                </p>
                <button type="button" onClick={() => void openLibrary()}>
                  Load Saved Designs
                </button>
                {designs?.length === 0 && <p>No Saved Designs.</p>}
                {designs?.map((item) => (
                  <button
                    key={item.kind + item.id}
                    type="button"
                    onClick={() => onChange(artworkDraft(item.art))}
                  >
                    {item.name}
                  </button>
                ))}
              </>
            )}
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
              onClick={() => choose()}
            >
              Automatic Artwork
            </button>
            {Object.keys(value).length > 0 && (
              <button type="button" onClick={() => onChange({})}>
                Clear All Artwork
              </button>
            )}
            {warning && (
              <p role="alert">
                Check The Title Against The Current Guarantee. Enable Automatic Guarantee Text To
                Keep It In Sync.
              </p>
            )}
            <button type="button" onClick={() => choose(recommended.id)}>
              Recommended · {recommended.name}
            </button>
            <button
              type="button"
              aria-pressed={isFavorite}
              onClick={() =>
                store({
                  ...library,
                  favorites: isFavorite
                    ? library.favorites.filter((id) => id !== favorite)
                    : [...library.favorites, favorite],
                })
              }
            >
              {isFavorite ? 'Remove From Favorites' : 'Add To Favorites'}
            </button>
            <label>
              Collection
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All Artwork</option>
                {['Favorites', 'Recent', ...new Set(MTT_THEMES.map((theme) => theme.category))].map(
                  (c) => (
                    <option key={c}>{c}</option>
                  )
                )}
              </select>
            </label>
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
                  onClick={() => choose(theme.id)}
                >
                  <MttGalleryImage
                    catalog={catalog}
                    source={theme.src}
                    name={
                      theme.id.startsWith('library-')
                        ? theme.id
                        : String(MTT_THEMES.indexOf(theme)).padStart(2, '0')
                    }
                  />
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
            <label>
              Seasonal Collection
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value)
                    onChange(artworkDraft(seasonalDesign(value, Number(e.target.value))));
                }}
              >
                <option value="">Choose A Design To Preview</option>
                {seasonalDesigns.map(([name], i) => (
                  <option key={name} value={i}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <details>
              <summary>Design Layers</summary>
              <details className="mtt-objects">
                <summary>
                  Featured Object · {value.feature ? objectName(value.feature - 1) : 'None'}
                </summary>
                <button
                  type="button"
                  onClick={() => onChange(artworkDraft({ ...value, feature: undefined }))}
                >
                  Remove Object
                </button>
                <div className="mtt-objects-grid">
                  {featuredObjects.map((src, i) => (
                    <button
                      key={src}
                      type="button"
                      title={objectName(i)}
                      aria-label={objectName(i)}
                      aria-pressed={value.feature === i + 1}
                      onClick={() => onChange(artworkDraft({ ...value, feature: i + 1 }))}
                    >
                      <MttGalleryImage
                        catalog={catalog}
                        source={src}
                        name={'feature-' + String(i + 1).padStart(3, '0')}
                      />
                    </button>
                  ))}
                </div>
              </details>
              <div className="mtt-style-controls">
                <label>
                  Artwork Rotation
                  <select
                    value={value.rotation ?? 'fixed'}
                    onChange={(e) => onChange(artworkDraft({ ...value, rotation: e.target.value }))}
                  >
                    <option value="fixed">Fixed</option>
                    <option value="rotate">Every Occurrence</option>
                    <option value="day">Day Of Week (UTC)</option>
                    <option value="season">Monthly (UTC)</option>
                  </select>
                </label>
                <label>
                  Accent
                  <select
                    value={value.accent ?? ''}
                    onChange={(e) => onChange(artworkDraft({ ...value, accent: e.target.value }))}
                  >
                    <option value="">Automatic</option>
                    {Object.keys(artworkAccents).map((c) => (
                      <option key={c} value={c}>
                        {c[0].toUpperCase() + c.slice(1)}
                      </option>
                    ))}
                  </select>
                </label>
                {(Object.keys(controls) as (keyof typeof controls)[]).map((field) => {
                  if (field === 'feature') return null;
                  const [min, max] = controls[field];
                  const n =
                    value[field] ?? (field === 'scale' ? 100 : field === 'focal' ? 32 : min);
                  return (
                    <label key={field}>
                      {
                        {
                          frame: 'Frame',
                          light: 'Lighting',
                          typeface: 'Title Style',
                          focal: 'Image Position',
                          scale: 'Title Size',
                          motion: 'Motion (0 Is Off)',
                        }[field]
                      }{' '}
                      ·{' '}
                      {field === 'motion' && value.motion
                        ? motionLayers(value.motion)?.label
                        : (value[field] ?? 'Auto')}
                      <input
                        type="range"
                        min={min}
                        max={max}
                        value={n}
                        onChange={(e) =>
                          onChange(artworkDraft({ ...value, [field]: Number(e.target.value) }))
                        }
                      />
                    </label>
                  );
                })}
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      artworkDraft({
                        theme: value.theme,
                        imageUrl: value.imageUrl,
                        includeGuarantee: value.includeGuarantee,
                      })
                    )
                  }
                >
                  Reset Layers
                </button>
              </div>
            </details>
            {consent && (
              <label>
                Upload Layer
                <select value={asset} onChange={(e) => setAsset(e.target.value as typeof asset)}>
                  <option value="imageUrl">Background</option>
                  <option value="logoUrl">Club Logo</option>
                  <option value="sponsorUrl">Sponsor</option>
                </select>
              </label>
            )}
            {consent && value[asset] && (
              <button
                type="button"
                onClick={() => onChange(artworkDraft({ ...value, [asset]: undefined }))}
              >
                Remove Selected Layer
              </button>
            )}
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
          <div className="mtt-designer__preview" ref={previewPanel}>
            {typeof document !== 'undefined' && document.fullscreenEnabled && (
              <button
                type="button"
                onClick={() =>
                  void (
                    document.fullscreenElement
                      ? document.exitFullscreen()
                      : previewPanel.current?.requestFullscreen()
                  )?.catch(() => setError('Full Screen Unavailable.'))
                }
              >
                Toggle Full Screen
              </button>
            )}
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
  const external = JSON.stringify(artworkDraft(tournament.mtt_artwork));
  const seen = useRef(external);
  const [conflict, setConflict] = useState(false);
  useEffect(() => {
    if (seen.current === external || saving) return;
    seen.current = external;
    const next = artworkDraft(JSON.parse(external));
    if (JSON.stringify(draft) !== JSON.stringify(saved)) {
      setConflict(true);
      setMessage('Artwork Changed Elsewhere. Discard To Load The Latest Version.');
      return;
    }
    setSaved(next);
    setDraft(next);
    setMessage('');
  }, [external, draft, saved, saving]);
  async function save() {
    if (lock.current || busy || conflict) return;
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
        disabled={saving || conflict}
        series={schedule}
      />
      {JSON.stringify(saved) !== JSON.stringify(draft) && (
        <div>
          <button
            type="button"
            disabled={busy || saving}
            onClick={() => {
              const next = conflict ? artworkDraft(tournament.mtt_artwork) : saved;
              setSaved(next);
              setDraft(next);
              setConflict(false);
              setMessage('');
            }}
          >
            Discard
          </button>
          <button type="button" disabled={busy || saving || conflict} onClick={() => void save()}>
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
    ['spin', 'sng', 'fixed_board'].includes(String(row.config?.type)) ||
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
            !['spin', 'sng', 'fixed_board'].includes(String(row.config.type)) &&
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
