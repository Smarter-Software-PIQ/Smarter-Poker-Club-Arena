import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { isNativePlatform } from '../../lib/appBase';
import { openInBrowser } from '../../lib/openExternal';
import {
  evaluateTriviaLiveBanner,
  markTriviaRoundAlerted,
  hasTriviaRoundAlerted,
  type TriviaBannerSnapshot,
} from '../../trivia/triviaLiveBannerModel';
import { useTriviaSnapshot } from '../../trivia/useTriviaSnapshot';
import './TriviaSeatReminder.css';

function playable(snapshot: TriviaBannerSnapshot | null) {
  if (!snapshot?.event?.viewer?.entered || !snapshot.myRun?.current?.matchupId) return null;
  const model = evaluateTriviaLiveBanner({
    ...snapshot,
    nowMs: Date.now() + snapshot.serverOffsetMs,
    signedIn: true,
    includeDismissed: true,
  });
  return model?.kind === 'round_open' ? model : null;
}

export default function TriviaSeatReminder({ userId }: { userId: string }) {
  const snapshot = useTriviaSnapshot(true, userId);
  const [closed, setClosed] = useState('');
  const [, expire] = useState(0);
  const model = playable(snapshot);
  const key = model ? userId + ':' + model.dedupeKey : '';
  const dismissed = key && (closed === key || hasTriviaRoundAlerted('closed:' + key));

  useEffect(() => {
    const deadline = Date.parse(snapshot?.myRun?.current?.deadlineAt ?? '');
    if (!key || !snapshot || !Number.isFinite(deadline)) return;
    const timer = setTimeout(
      () => expire((n) => n + 1),
      Math.max(0, deadline - Date.now() - snapshot.serverOffsetMs)
    );
    return () => clearTimeout(timer);
  }, [key, snapshot]);

  useEffect(() => {
    const reminder = playable(snapshot);
    if (!reminder || dismissed || hasTriviaRoundAlerted(key)) return;
    markTriviaRoundAlerted(key);
    if (typeof window.Notification !== 'function' || window.Notification.permission !== 'granted')
      return;
    try {
      const note = new window.Notification(reminder.headline, {
        body: reminder.detail,
        tag: 'ca-trivia-' + reminder.dedupeKey,
      });
      note.onclick = () => {
        window.focus();
        if (playable(snapshot)) openInBrowser(reminder.href);
        note.close();
      };
      return () => note.close();
    } catch {
      // Mobile browsers can require service workers. The in-app seat stays available.
    }
  }, [key, dismissed, snapshot]);

  if (!model || dismissed) return null;
  function dismiss() {
    markTriviaRoundAlerted('closed:' + key);
    setClosed(key);
  }

  // The destination loads the signed-in run again before it starts or resumes
  // questions. Open on the gesture so the browser keeps the poker table alive.
  return createPortal(
    <aside className="trivia-seat" aria-label="Your Trivia Live Seat" aria-live="polite">
      <a
        href={model.href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (!playable(snapshot)) {
            event.preventDefault();
          } else if (isNativePlatform()) {
            event.preventDefault();
            openInBrowser(model.href);
          }
          dismiss();
        }}
      >
        <span>Trivia Live · Round {model.roundNumber}</span>
        <strong>Take Your Seat</strong>
      </a>
      <button type="button" aria-label="Dismiss This Trivia Round" onClick={dismiss}>
        ×
      </button>
    </aside>,
    document.body
  );
}
