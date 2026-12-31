import { wholePrizePool } from '../../utils/tournamentPrizeFunding';
import { MttFileDownload } from './MttFileDownload';
import { isSatelliteEvent } from '../../../server/src/tournament/isSatelliteEvent';
import { featuredObjects } from './mttObjects';
import { tournamentRowUnitCents } from './details/types';
import { moneyAdjectiveAtUnit, cutNumberFormat } from '../../utils/format';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { mttTitle, resolveMttTheme, artworkImage } from './MttArtwork';
import { totalBuyIn } from '../../utils/buyIn';
import { gameTypeLabel } from '../../utils/handFormat';
import { artworkDraft, artworkAccents } from '../../lib/mttArtworkDraft';
import './MttExport.css';

export const promoFormats = {
  'Portrait Post': [1080, 1350],
  'Square Post': [1080, 1080],
  Story: [1080, 1920],
  Television: [1920, 1080],
  'Event Flyer': [1240, 1754],
  Results: [1080, 1080],
} as const;
type Format = keyof typeof promoFormats;
type Event = Record<string, unknown>;
export function promoLines(t: Event) {
  const completed = String(t.status).toUpperCase() === 'COMPLETED';
  const time = new Date(String(t.start_time ?? t.startTime ?? ''));
  const guarantee = Number(t.guaranteed_prize ?? t.guaranteedPrize);
  const pool = Number(t.prize_pool),
    amount = t.buy_in_amount ?? t.buy_in;
  const number = cutNumberFormat('en-US', { maximumFractionDigits: 2 });
  const fee = Number(t.buy_in_fee);
  const cost =
    amount != null &&
    Number.isFinite(Number(amount)) &&
    t.buy_in_fee != null &&
    Number.isFinite(fee)
      ? totalBuyIn(Number(amount), fee, t)
      : null;
  return [
    mttTitle(t),
    completed
      ? pool > 0 && t.prize_pool_finalized === true
        ? number.format(wholePrizePool(pool)) + ' Prize Pool'
        : 'Final Results'
      : guarantee > 0 && Number.isFinite(guarantee)
        ? number.format(guarantee) + ' Guaranteed'
        : '',
    [
      gameTypeLabel(String(t.game_type ?? t.gameType ?? '')),
      !completed && cost != null
        ? cost === 0
          ? 'Free Entry'
          : number.format(cost) +
            ('arena' in t ? ' ' + moneyAdjectiveAtUnit(tournamentRowUnitCents(t)) : '') +
            ' Entry'
        : '',
    ]
      .filter(Boolean)
      .join('   •   '),
    Number.isFinite(time.getTime())
      ? time.toLocaleString('en-US', {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })
      : '',
  ];
}

async function loadImage(src: string) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.src = src;
  await img.decode();
  return img;
}
function publicGraphic(t: Event) {
  return (
    t.is_private === false &&
    !t.password_required &&
    !['CANCELED', 'CANCELLED'].includes(String(t.status).toUpperCase())
  );
}
type Finish = { user_id: string; username: string; position?: number; status: string };
export function ownWinnerName(t: Event, entries: readonly Finish[], viewer?: string) {
  if (
    !viewer ||
    !publicGraphic(t) ||
    t.status !== 'COMPLETED' ||
    t.prize_pool_finalized !== true ||
    isSatelliteEvent(t)
  )
    return;
  const first = entries.filter((e) => e.position === 1);
  const winner = first[0];
  if (
    first.length !== 1 ||
    winner.user_id !== viewer ||
    winner.status !== 'winner' ||
    !winner.username.trim()
  )
    return;
  return winner.username.trim();
}
export async function renderPromo(t: Event, format: Format, winnerName?: string) {
  if (!publicGraphic(t)) throw Error('Public Events Only');
  const [width, height] = promoFormats[format],
    u = Math.min(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Canvas unavailable');
  const design = artworkDraft(t.mtt_artwork ?? t.mttArtwork);
  const src = artworkImage(t, design.imageUrl) ?? resolveMttTheme(t).src;
  const img = await loadImage(src);
  const scale = Math.max(width / img.width, height / img.height);
  ctx.drawImage(
    img,
    ((width - img.width * scale) * (design.focal ?? 32)) / 100,
    (height - img.height * scale) / 2,
    img.width * scale,
    img.height * scale
  );
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, '#020b1ca1');
  shade.addColorStop(0.29, '#0000000a');
  shade.addColorStop(0.61, '#031027e8');
  shade.addColorStop(1, '#020711');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
  const rim = ctx.createLinearGradient(0, 0, width, height);
  ['#9ab6ca', '#ffffff', '#344860', artworkAccents[design.accent ?? 'ice'], '#e7f1ff'].forEach(
    (c, i) => rim.addColorStop(i / 4, c)
  );
  ctx.strokeStyle = rim;
  ctx.lineWidth = u * 0.009;
  ctx.strokeRect(0.017 * u, 0.017 * u, width - 0.034 * u, height - 0.034 * u);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowBlur = u * 0.015;
  ctx.shadowColor = '#020510';
  const draw = (text: string, y: number, size: number, color: string | CanvasGradient) => {
    let px = u * size;
    ctx.font = 'italic 900 ' + px + 'px Arial';
    while (ctx.measureText(text).width > width * 0.87 && px > 22) {
      px -= 2;
      ctx.font = 'italic 900 ' + px + 'px Arial';
    }
    // The accent gradient includes dark steel stops. Keep it on the frame
    // and outline the lettering against both bright and dark photographs.
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#030b19';
    ctx.lineWidth = Math.max(2, px * 0.085);
    ctx.strokeText(text, width / 2, height * y, width * 0.87);
    ctx.fillStyle = color;
    ctx.fillText(text, width / 2, height * y, width * 0.87);
  };
  draw('SMARTER.POKER', 0.09, 0.044, '#f4f9ff');
  for (const [i, path] of [design.logoUrl, design.sponsorUrl].entries()) {
    const url = artworkImage(t, path);
    if (!url) continue;
    const logo = await loadImage(url);
    const k = Math.min((0.17 * u) / logo.width, (0.11 * u) / logo.height);
    ctx.drawImage(
      logo,
      i ? width - 0.055 * u - logo.width * k : 0.055 * u,
      0.055 * u,
      logo.width * k,
      logo.height * k
    );
  }
  const results = format === 'Results' && t.status === 'COMPLETED';
  const feature = results ? 1 : design.feature;
  if (feature) {
    const emblem = await loadImage(featuredObjects[feature - 1]);
    const size = u * 0.27;
    ctx.drawImage(emblem, (width - size) / 2, height * 0.32 - size / 2, size, size);
  }
  const [name, prize, game, time] = promoLines(t);
  draw(name.toUpperCase(), 0.55, 0.094, '#f4f9ff');
  draw(prize, 0.665, 0.066, '#ffcf67');
  draw(results && winnerName ? 'CHAMPION · ' + winnerName : game, 0.775, 0.044, '#fff');
  draw(time, 0.889, 0.041, '#bfeaff');
  return canvas.toDataURL('image/png');
}

// Both renderers produce local canvas PNGs. Share exactly the bytes shown.
function previewPng(url: string) {
  const prefix = 'data:image/png;base64,';
  if (!url.startsWith(prefix) || url.length === prefix.length) throw Error('Invalid Preview');
  const bytes = atob(url.slice(prefix.length));
  const png = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) png[i] = bytes.charCodeAt(i);
  return new Blob([png], { type: 'image/png' });
}

export function MttExport({
  tournament,
  entries = [],
  viewer,
}: {
  tournament: object;
  entries?: readonly Finish[];
  viewer?: string;
}) {
  const t = tournament as Event;
  const dialog = useRef<HTMLDialogElement>(null);
  const completed = String(t.status).toUpperCase() === 'COMPLETED';
  const [format, setFormat] = useState<Format>(completed ? 'Results' : 'Portrait Post');
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{ key: string; url: string } | null>(null);
  const allowed = publicGraphic(t);
  const winner = ownWinnerName(t, entries, viewer);
  const [optIn, setOptIn] = useState('');
  const identity = winner && format === 'Results' ? JSON.stringify([t.id, viewer, winner]) : '';
  const approvedName = identity && optIn === identity ? winner : undefined;
  const key =
    open && allowed
      ? JSON.stringify([
          t.id,
          t.status,
          t.mtt_artwork ?? t.mttArtwork,
          t.club_id,
          t.union_id,
          resolveMttTheme(t).id,
          promoLines(t),
          approvedName,
          format,
        ])
      : '';
  const source = useRef(t);
  source.current = t;
  useEffect(() => {
    if (!key) {
      setResult(null);
      return;
    }
    let current = true;
    void renderPromo(source.current, format, approvedName).then(
      (url) => {
        if (current) setResult({ key, url });
      },
      () => {
        if (current) setResult({ key, url: '' });
      }
    );
    return () => {
      current = false;
    };
  }, [key, format, approvedName]);
  if (typeof document === 'undefined' || !allowed) return null;
  return (
    <>
      <button
        type="button"
        aria-label="Export Tournament Graphic"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        Graphic
      </button>
      {createPortal(
        <dialog
          className="mtt-export"
          ref={dialog}
          aria-label="Tournament Graphic"
          onClose={() => {
            setOpen(false);
            setOptIn('');
            setResult(null);
          }}
        >
          <button type="button" onClick={() => dialog.current?.close()}>
            Close
          </button>
          <label>
            Graphic Size
            <select value={format} onChange={(e) => setFormat(e.target.value as Format)}>
              {(Object.keys(promoFormats) as Format[])
                .filter((f) => completed || f !== 'Results')
                .map((f) => (
                  <option key={f} value={f}>
                    {f} · {promoFormats[f].join(' × ')}
                  </option>
                ))}
            </select>
          </label>
          {identity && (
            <label>
              <input
                type="checkbox"
                checked={optIn === identity}
                onChange={(e) => setOptIn(e.currentTarget.checked ? identity : '')}
              />{' '}
              Include My Winner Name ({winner})
            </label>
          )}
          {open &&
            (result?.key !== key ? (
              <p role="status">Preparing Preview…</p>
            ) : result.url ? (
              <>
                <img src={result.url} alt={mttTitle(t)} />
                <MttFileDownload
                  key={JSON.stringify([viewer, key])}
                  filename={'Tournament-' + format + '.png'}
                  file={() => previewPng(result.url)}
                >
                  Download PNG
                </MttFileDownload>
              </>
            ) : (
              <p role="alert">Graphic Unavailable. Check The Event Images And Try Again.</p>
            ))}
        </dialog>,
        document.body
      )}
    </>
  );
}

export function publicSchedule(events: Event[], start: string, span: 1 | 7) {
  const first = new Date(start + 'T00:00:00'),
    end = new Date(first);
  end.setDate(end.getDate() + span);
  return events
    .filter((t) => {
      const time = new Date(String(t.start_time));
      return (
        t.is_private === false &&
        !t.password_required &&
        ['REGISTERING', 'ANNOUNCED', 'UPCOMING', 'SCHEDULED'].includes(
          String(t.status).toUpperCase()
        ) &&
        time >= first &&
        time < end
      );
    })
    .sort((a, b) => Date.parse(String(a.start_time)) - Date.parse(String(b.start_time)));
}
export async function renderSchedule(rows: Event[], span: 1 | 7, page: number) {
  const width = span === 7 ? 1920 : 1080,
    height = span === 7 ? 1080 : 1350;
  const columns = span === 7 ? 2 : 1,
    pageSize = columns * 6;
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
  if (!visible.length || visible.some((row) => !publicGraphic(row)))
    throw Error('No Public Events');
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Canvas Unavailable');
  ctx.fillStyle = '#041022';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#f1f8ff';
  ctx.font = 'italic 900 50px Arial';
  ctx.fillText(span === 7 ? 'Weekly Tournament Schedule' : 'Daily Tournaments', 40, 72);
  ctx.font = 'bold 24px Arial';
  ctx.fillStyle = '#afdfff';
  ctx.textAlign = 'right';
  ctx.fillText(
    'SMARTER.POKER    ' + (page + 1) + ' / ' + Math.ceil(rows.length / pageSize),
    width - 42,
    66
  );
  ctx.textAlign = 'left';
  const tile = (width - 60) / columns,
    h = (height - 150) / 6;
  const images = await Promise.all(
    visible.map((t) =>
      loadImage(artworkImage(t, artworkDraft(t.mtt_artwork).imageUrl) ?? resolveMttTheme(t).src)
    )
  );
  const emblems = await Promise.all(
    visible.map((t) => {
      const n = artworkDraft(t.mtt_artwork).feature;
      return n ? loadImage(featuredObjects[n - 1]) : null;
    })
  );
  visible.forEach((row, i) => {
    const x = 32 + tile * (i % columns),
      y = 108 + Math.floor(i / columns) * h;
    const img = images[i],
      w = tile - 14;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h - 10);
    ctx.clip();
    const ratio = Math.max((w * 0.52) / img.width, (h - 10) / img.height);
    ctx.drawImage(
      img,
      x,
      y + (h - 10 - img.height * ratio) / 2,
      img.width * ratio,
      img.height * ratio
    );
    const bg = ctx.createLinearGradient(x, y, x + w, y);
    bg.addColorStop(0, '#06163300');
    bg.addColorStop(0.35, '#081832f5');
    bg.addColorStop(0.5, '#0a1930');
    ctx.fillStyle = bg;
    ctx.fillRect(x, y, w, h);
    const emblem = emblems[i];
    if (emblem) ctx.drawImage(emblem, x + w * 0.15 - h * 0.35, y + h * 0.11, h * 0.7, h * 0.7);
    ctx.strokeStyle = '#adcdeb';
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, w, h - 10);
    const [name, prize, game, time] = promoLines(row);
    for (const [line, txt] of [name, [prize, game].filter(Boolean).join(' · '), time].entries()) {
      ctx.font = line === 0 ? 'italic 900 34px Arial' : '700 24px Arial';
      ctx.fillStyle = ['#ffffff', '#ffda89', '#c4e7ff'][line];
      ctx.fillText(txt, x + w * 0.32, y + h * (0.29 + 0.24 * line), w * 0.65);
    }
    ctx.restore();
  });
  return canvas.toDataURL('image/png');
}
export function ScheduleExport({ events }: { events: Event[] }) {
  const [start, setStart] = useState(() => {
    const now = new Date();
    return [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');
  });
  const [span, setSpan] = useState<1 | 7>(7),
    [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ key: string; url: string } | null>(null);
  const rows = publicSchedule(events, start, span),
    total = Math.ceil(rows.length / (span === 7 ? 12 : 6));
  const key = JSON.stringify([rows, start, span, page]);
  return (
    <details>
      <summary>Schedule Graphics</summary>
      <p>Public Booked Events Only · Local Time · {rows.length} Events</p>
      <label>
        Starting Day
        <input
          type="date"
          value={start}
          onChange={(e) => {
            setPage(0);
            setStart(e.target.value);
          }}
        />
      </label>
      <label>
        Format
        <select
          value={span}
          onChange={(e) => {
            setPage(0);
            setSpan(e.target.value === '1' ? 1 : 7);
          }}
        >
          <option value="1">Daily Flyer</option>
          <option value="7">Weekly Landscape</option>
        </select>
      </label>
      {total > 1 && (
        <label>
          Page
          <select value={page} onChange={(e) => setPage(Number(e.target.value))}>
            {Array.from({ length: total }, (_, i) => (
              <option key={i} value={i}>
                {i + 1}
              </option>
            ))}
          </select>
        </label>
      )}
      <button
        type="button"
        disabled={busy || page >= total}
        onClick={async () => {
          setBusy(true);
          try {
            setPreview({ key, url: await renderSchedule(rows, span, page) });
          } catch {
            setPreview({ key, url: '' });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Preparing…' : 'Preview Schedule'}
      </button>
      {preview?.key === key &&
        (preview.url ? (
          <>
            <img style={{ width: '100%' }} src={preview.url} alt="Schedule Preview" />
            <MttFileDownload
              key={key}
              filename={'Tournaments-' + start + '-' + (page + 1) + '.png'}
              file={() => previewPng(preview.url)}
            >
              Download Schedule
            </MttFileDownload>
          </>
        ) : (
          <p role="alert">Check The Schedule Artwork Before Exporting.</p>
        ))}
    </details>
  );
}
