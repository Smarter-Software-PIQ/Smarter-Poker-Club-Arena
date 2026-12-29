import { startJackpotFilm } from './jackpotFilm';
import React, { useEffect, useRef, useState } from 'react';
import { soundService } from '../../services/SoundService';
import { getAvatarWithFallback } from '../../utils/avatarGenerator';
import { reportError } from '../../utils/errorReporter';
import { downloadBlob } from '../../utils/downloadCsv';
import { shareButtonLabel, shareFile, canShareFile } from '../../lib/share';
import './Cinema.css';

const loaders = {
  bbj: () => import('./bbj.js'),
  champion: () => import('./champion.js'),
  final: () => import('./final.js'),
  heads: () => import('./heads.js'),
};
const base = import.meta.env.BASE_URL + 'arena-motion/';
type Player = { userId: string; username: string; chips: number; avatar?: string };
type Data = {
  players?: Player[];
  tournamentId?: string;
  total?: string;
  share?: string;
  prize?: string;
  name?: string;
  unit?: string;
};
type Kind = keyof typeof loaders;
async function prepare(kind: Kind, data: Data) {
  const module = loaders[kind]();
  const { tournamentId, players } = data;
  const assets = {
    fonts: { Display: base + 'display.woff2' },
    images: (kind === 'heads' ? ['sky'] : ['cam', 'arena']).map((s) => base + s + '.webp'),
    tournamentId,
    avatars: [] as string[],
  };
  if (players && tournamentId) {
    const { supabase } = await import('../../lib/supabase');
    const award =
      kind === 'heads'
        ? import('./rewards.js')
            .then((m) => m.getTournamentAward(supabase, tournamentId))
            .catch((e) => {
              reportError(e, 'Heads Up prize');
              return null;
            })
        : null;
    const missing = players.filter((p) => !p.avatar).map((p) => p.userId);
    const profiles = new Map<string, string>();
    if (missing.length) {
      const result = await supabase
        .from('profiles')
        .select('id,arena_avatar_url')
        .in('id', missing);
      if (result.error) reportError(result.error, 'Finalists portraits');
      for (const row of result.data ?? []) profiles.set(row.id, row.arena_avatar_url);
    }
    const roster = players.map((p, i) => ({ ...p, avatar: String(i) }));
    assets.avatars = players.map((p) =>
      getAvatarWithFallback(p.avatar || profiles.get(p.userId), p.userId, p.username, 320)
    );
    const input = {
      tournamentId,
      players: roster,
      player1: roster[0],
      player2: roster[1],
      award: await award,
    };
    return (await module).create(input, assets);
  }
  return (await module).create(data, assets);
}
type Film = Awaited<ReturnType<typeof prepare>>;
function dispose(f: Film) {
  f.canvas.remove();
  f.scene.traverse((obj) => {
    if (!('geometry' in obj)) return;
    const mesh = obj as import('three').Mesh;
    mesh.geometry.dispose();
    for (const mat of [mesh.material].flat()) {
      for (const prop of Object.values(mat)) if (prop?.isTexture) prop.dispose();
      mat.dispose();
    }
  });
  f.scene.environment?.dispose();
  f.renderer.dispose();
  f.renderer.forceContextLoss();
}
export function Cinema({
  kind,
  data,
  label,
  close,
  onEnded,
  allowed = true,
}: {
  kind: Kind;
  data: Data;
  label: string;
  close: () => void;
  onEnded?: () => void;
  allowed?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;
  const [ready, set] = useState(false);
  const [failed, fail] = useState(false);
  const signature = JSON.stringify(data);
  useEffect(() => {
    const host = ref.current;
    if (!host || !window.WebGL2RenderingContext) return;
    let stopped = false,
      id = 0,
      film: Film | undefined;
    const start = performance.now();
    set(false);
    fail(false);
    const startOnPage = () => {
      void prepare(kind, JSON.parse(signature))
        .then((f) => {
          if (stopped) {
            dispose(f);
            return;
          }
          film = f;
          host.append(f.canvas);
          // Loading the 3D scene must not consume the champion's playback time.
          const playbackStart = kind === 'champion' ? performance.now() : start;
          const duration = kind === 'heads' || kind === 'final' ? 7.97 : 10.96;
          let endedNotified = false;
          const tick = () => {
            if (stopped) return;
            const t = Math.min((performance.now() - playbackStart) / 1000, duration);
            try {
              f.draw(t);
            } catch (e) {
              fail(true);
              reportError(e, 'Arena animation');
              return;
            }
            if (t < duration) {
              id = requestAnimationFrame(tick);
            } else if (!endedNotified) {
              endedNotified = true;
              onEndedRef.current?.();
            }
          };
          tick();
          set(true);
        })
        .catch((e) => {
          if (!stopped) {
            fail(true);
            reportError(e, 'Arena film ' + kind);
          }
        });
    };
    const stopWorker =
      kind === 'bbj'
        ? startJackpotFilm(host, JSON.parse(signature), start, () => set(true), startOnPage)
        : undefined;
    if (!stopWorker) startOnPage();
    return () => {
      stopped = true;
      stopWorker?.();
      cancelAnimationFrame(id);
      if (film) dispose(film);
    };
  }, [kind, signature]);
  useEffect(() => {
    if (allowed && (kind === 'champion' || kind === 'bbj'))
      return soundService.playArenaScore?.(kind);
  }, [kind, allowed]);
  async function share() {
    const canvas = ref.current?.querySelector('canvas');
    if (!canvas) return;
    try {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) return;
      const current = () => ref.current?.querySelector('canvas') === canvas;
      if (!current()) return;
      await shareFile({
        source: 'Cinema.' + kind,
        title: label,
        filename: 'Smarter-Poker-' + kind + '.png',
        blob,
        download: async (name, image) => {
          if (!(await downloadBlob(name, image, current))) throw new Error('Share unavailable');
        },
      });
    } catch (e) {
      if ((e as Error).name !== 'AbortError') reportError(e, 'Share celebration');
    }
  }
  return (
    <div
      hidden={!ready || failed}
      className="arena-film"
      data-film={kind}
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
    >
      <div className="arena-film-screen" ref={ref} />
      {ready && !failed && (
        <div className="arena-film-controls">
          <button type="button" onClick={share}>
            {shareButtonLabel('image', canShareFile('image/png', 'celebration.png'))}
          </button>
          <button type="button" onClick={close}>
            Close
          </button>
        </div>
      )}
    </div>
  );
}
export function BubbleFilm({ allowed }: { allowed: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.muted = true;
    const stop = allowed ? soundService.playArenaScore?.('bubble') : undefined;
    void video.play().catch((e) => reportError(e, 'Bubble Burst'));
    return () => {
      video.pause();
      stop?.();
    };
  }, [allowed]);
  return (
    <video
      className="arena-film"
      aria-label="The Bubble Just Burst. All Players Are Now In The Money!"
      muted
      playsInline
      ref={ref}
      src={base + 'bubble.mp4'}
    />
  );
}
