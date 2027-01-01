/**
 * The VIP card at the end of the free week, or of a free month from before it, over a lobby (Dan, 2026-12-23: "push the $1 VIP when it
 * expires"). Loaded by the two lobby pages after they are on screen, so it costs the first load
 * nothing. The server decides whether, which and at what price, and has recorded the showing by the
 * time it answers: this only picks a quiet moment to ask, and a quiet moment to open.
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { reportError } from '../../utils/errorReporter';
import { IS_NATIVE_BUILD } from '../../lib/appBase';
import { usePromptTurn } from '../../lib/promptLane';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import {
  VIP_WEEK_OFFER_SHOWS,
  isVipWeekOfferLobby,
  lobbyIsQuiet,
  parseVipWeekOffer,
  vipWeekOfferCopy,
  type VipWeekOffer as Offer,
} from '../../lib/vipWeekOffer';
import seal from './vip-seal.webp';
import scene from './vip-scene.webp';
import styles from './VipWeekOffer.module.css';

const LOOK_MS = 4_000;
const ASK_AGAIN_MS = 60 * 60_000;

/** Held for this page load only, across the two lobbies: when we asked, and an answer not opened yet. */
const held: { userId: string | null; askedAt: number; offer: Offer | null } = {
  userId: null,
  askedAt: 0,
  offer: null,
};

async function session() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

/** Ask once a page load, and again an hour later. The answer waits in `held` until it can open. */
async function ask(): Promise<void> {
  const current = await session();
  const userId = current?.user.id ?? null;
  if (!userId || !current?.access_token) return;
  if (held.userId !== userId) Object.assign(held, { userId, askedAt: 0, offer: null });
  if (held.offer || Date.now() - held.askedAt < ASK_AGAIN_MS) return;
  held.askedAt = Date.now();
  const response = await fetch('/api/store/vip-week-offer', {
    method: 'POST',
    cache: 'no-store',
    headers: {
      Authorization: `Bearer ${current.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ shows: VIP_WEEK_OFFER_SHOWS }),
  });
  const offer = parseVipWeekOffer(response.ok, await response.json().catch(() => null));
  if (offer && held.userId === userId) held.offer = offer;
}

/** The World Hub's API is on smarter.poker, not on the static host; the store app sells its own way. */
const canAsk = () => !IS_NATIVE_BUILD && !window.location.hostname.startsWith('ca-static.');

export default function VipWeekOffer() {
  const { pathname } = useLocation();
  const lobby = isVipWeekOfferLobby(pathname);
  const [offer, setOffer] = useState<Offer | null>(null);
  // One automatic sheet at a time: this waits for the others, and they wait for this.
  const { onScreen, clear } = usePromptTurn('vip-week', lobby && !!offer);
  const myTurn = useRef(clear);
  myTurn.current = clear;

  useEffect(() => {
    if (!lobby || !canAsk()) return undefined;
    let live = true;
    let busy = false;
    const timer = window.setInterval(() => {
      if (busy || !myTurn.current || !lobbyIsQuiet()) return;
      if (!held.offer && held.userId && Date.now() - held.askedAt < ASK_AGAIN_MS) return;
      busy = true;
      ask()
        .catch((error) => reportError(error, 'VipWeekOffer.ask')) // asked again on a later visit
        .then(() => {
          busy = false;
          // Something may have opened while we were asking: then it waits for the next look.
          if (!live || !held.offer || !myTurn.current || !lobbyIsQuiet()) return;
          setOffer(held.offer);
          held.offer = null;
        });
    }, LOOK_MS);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [lobby]);

  if (!offer || !lobby || !onScreen) return null;
  return <VipWeekOfferDialog offer={offer} onClose={() => setOffer(null)} />;
}

function Well({ value, label }: { value: number; label: string }) {
  return (
    <div className={styles.well}>
      <strong>{value.toLocaleString('en-US')}</strong>
      <span>{label}</span>
    </div>
  );
}

export function VipWeekOfferDialog({ offer, onClose }: { offer: Offer; onClose: () => void }) {
  const copy = vipWeekOfferCopy(offer);
  const trap = useFocusTrap<HTMLDivElement>(true, '[data-vip-week-offer-title]');
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = overflow;
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return createPortal(
    <div
      className={styles.backdrop}
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <div
        ref={trap}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="vip-week-offer-title"
        data-popup-chassis="none"
        data-vip-week-offer={offer.moment}
        data-vip-week-price={offer.price}
      >
        <header className={styles.head}>
          <img className={styles.scene} src={scene} alt="" width={620} height={196} />
          <span className={styles.seal} aria-hidden="true">
            <img src={seal} alt="" width={176} height={176} />
          </span>
          <h2 id="vip-week-offer-title" data-vip-week-offer-title="" tabIndex={-1}>
            {copy.title}
          </h2>
          <button
            type="button"
            className={styles.close}
            onClick={onClose}
            aria-label="Close VIP Offer"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <div className={styles.body}>
          <p className={styles.lead}>{copy.line}</p>
          {/* The price, its terms and both answers come first: a phone shows them without scrolling. */}
          <div className={styles.price}>
            <strong>{copy.price}</strong>
            <p>{copy.then}</p>
            {copy.verify && <p className={styles.verify}>{copy.verify}</p>}
          </div>
          {offer.price === 'intro' && (
            <div className={styles.two}>
              <Well value={25} label="Promo Chips With Your First Month" />
              <Well value={500} label="Diamonds With Your First Month" />
            </div>
          )}
          <div className={styles.actions}>
            <a
              className={styles.join}
              href="/hub/vip-membership/monthly?entry=ca_lobby_week"
              data-vip-week-offer-cta=""
            >
              {copy.cta}
            </a>
            <button
              type="button"
              className={styles.later}
              onClick={onClose}
              data-vip-week-offer-later=""
            >
              Not Now
            </button>
          </div>
          {copy.terms && <p className={styles.terms}>{copy.terms}</p>}
          {offer.recap && (
            <section>
              <h3>{copy.recapTitle}</h3>
              <div className={styles.three}>
                <Well value={offer.recap.rabbitHunts} label="Rabbit Hunts Used" />
                <Well value={offer.recap.timeBanks} label="Time Banks Used" />
                <Well value={offer.recap.throwables} label="Throwables Used" />
              </div>
            </section>
          )}
          <ul className={styles.rows} aria-label="What VIP Includes">
            {copy.rows.map(([label, detail]) => (
              <li key={label}>
                <span>{label}</span>
                <span>{detail}</span>
              </li>
            ))}
          </ul>
          <a className={styles.all} href="/hub/vip-membership#vip-wall">
            See Everything VIP Includes
          </a>
        </div>
      </div>
    </div>,
    document.body
  );
}
