import { useEffect, useMemo, useRef, useState } from 'react';
import { useClubWorkspace } from '../../contexts/ClubWorkspaceContext';
import { useLocation } from 'react-router-dom';
import {
  alreadyAnswered,
  canWatchTutorial,
  claim,
  isClubLanding,
  loadHost,
  loadInstallLesson,
  type InstallPlatform,
} from '../../lib/pokerTutorial';
import { usePromptTurn } from '../../lib/promptLane';
import { useUserStore } from '../../stores/useUserStore';
import { useMasterBusSubscription } from '../../hooks/useMasterBusSubscription';
import { reportError } from '../../utils/errorReporter';

interface Props {
  club: boolean;
  install?: InstallPlatform;
  // A deliberate replay or install guide never consumes admission.
  onReplayEnd?: (unavailable: boolean) => void;
}

export default function PokerTutorial({ club, onReplayEnd, install }: Props) {
  const account = useUserStore((state) => state.user?.id);
  const { pathname, search, hash } = useLocation();
  const replay = Boolean(onReplayEnd || install);
  const onEnd = useRef(onReplayEnd);
  onEnd.current = onReplayEnd;
  const [done, setDone] = useState(false);
  const workspace = useClubWorkspace();
  // A positive answer sets storage while the tutorial is still on screen.
  // Evaluate the initial marker only on entry, never on each lobby render.
  const attempted = useMemo(() => !!account && alreadyAnswered(account), [account]);
  const isPlainOrWelcomeChips = !hash && (!search || search === '?welcome=chips');
  const ready =
    !done &&
    !!account &&
    canWatchTutorial(pathname) &&
    (replay ||
      (isPlainOrWelcomeChips &&
        !attempted &&
        (club ? isClubLanding(pathname, workspace) : pathname === '/')));
  const turn = usePromptTurn('poker-tutorial', ready);
  const controller = useRef<AbortController | null>(null);
  const stop = () => {
    controller.current?.abort();
    setDone(true);
    onEnd.current?.(false);
  };
  useMasterBusSubscription('TABLE_SEATED', ({ userId }) => {
    if (!userId || userId === account) stop();
  });
  useMasterBusSubscription('WAITLIST_SEAT_OFFERED', stop);

  useEffect(() => {
    if (!account || !turn.onScreen) return;
    const session = new AbortController();
    const { signal } = session;
    controller.current = session;
    const current = () =>
      !signal.aborted &&
      canWatchTutorial(pathname) &&
      useUserStore.getState().user?.id === account &&
      !document.hidden;
    const finish = (unavailable = false) => {
      if (signal.aborted) return;
      session.abort();
      setDone(true);
      onEnd.current?.(unavailable);
    };
    const cancel = () => finish();
    // A player who starts navigating during loading has priority over playback.
    const detach = () => {
      window.removeEventListener('pointerdown', cancel, true);
      window.removeEventListener('keydown', cancel, true);
    };
    window.addEventListener('pointerdown', cancel, true);
    window.addEventListener('keydown', cancel, true);
    const start = async () => {
      const [host, lesson] = await Promise.all([
        loadHost(),
        install ? loadInstallLesson(install, signal) : undefined,
      ]);
      if (
        !current() ||
        document.querySelector(
          'dialog[open], [role="alertdialog"], [role="dialog"][aria-modal="true"]'
        )
      )
        return finish();
      const opened = await host.open({
        club,
        signal,
        lesson,
        onClose: cancel,
        ...(replay ? {} : { claim: () => claim(account, current) }),
      });
      if (!opened) finish(replay);
    };
    void start()
      .catch(() => {
        if (!signal.aborted)
          reportError(new Error('Poker tutorial unavailable'), 'PokerTutorial.open');
        finish(replay);
      })
      .finally(detach);
    return () => {
      detach();
      session.abort();
      controller.current = null;
    };
  }, [account, club, install, pathname, replay, turn.onScreen]);
  return null;
}
