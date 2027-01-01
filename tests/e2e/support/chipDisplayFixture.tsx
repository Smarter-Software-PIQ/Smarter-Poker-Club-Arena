/* The real chips / BB switch on the real table, tournament dock and replays.
   Only the saved settings are stood in for, by state that starts where a new
   player starts: chips, and not asked. data-ask-first turns the question on. */
import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ToastProvider } from '../../../src/components/common/Toast';
import { TournamentHUD } from '../../../src/components/tournament/TournamentHUD';
import HandReplay from '../../../src/components/replay/HandReplay';
import { useChipDisplaySwitch } from '../../../src/hooks/useChipDisplaySwitch';
import { buildReplay, replayInputFromRow } from '../../../src/utils/handReplay';
import { Review } from './portraitRailScene';

const surface = document.documentElement.dataset.surface;

function Table() {
  const [showBB, setShowBB] = useState(false);
  const [askFirst, setAskFirst] = useState(document.documentElement.dataset.askFirst === 'true');
  const toggle = () => setShowBB((bb) => !bb);
  const { handlers, prompt, shown } = useChipDisplaySwitch({
    showBB,
    askFirst,
    onSwitch: toggle,
    onStopAsking: () => setAskFirst(false),
  });
  return (
    <>
      <Review
        chipDisplay={{ showBB: shown, handlers, toggle }}
        tournamentDockCollapsed={false}
        tournamentDock={
          document.documentElement.dataset.tournament === 'true' ? (
            <TournamentHUD
              tournamentId="chip-display-tournament"
              collapsed={false}
              onToggleCollapsed={() => {
                document.documentElement.dataset.dockToggled = 'true';
              }}
              dockOptions={{ showStackInBB: shown }}
            />
          ) : undefined
        }
      />
      {prompt}
    </>
  );
}

const model = buildReplay(
  replayInputFromRow({
    hand_number: 77,
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    pot_size: 20,
    button_seat: 1,
    players: [
      { userId: 'a', username: 'Alice', seat: 1, stack: 110, cards: [] },
      { userId: 'b', username: 'Bob', seat: 2, stack: 90, cards: [] },
    ],
    actions: [
      { seat: 1, userId: 'a', action: 'raise', amount: 10, stage: 'preflop' },
      { seat: 2, userId: 'b', action: 'call', amount: 8, stage: 'preflop' },
    ],
    winners: [{ userId: 'a', amount: 20, potIndex: 0 }],
  })
);

/* Nine players, the button on any seat: he opens, everybody calls, and the
   seat after him shoves. Every seat has a bet up at once, then an all-in. */
const nine = () => {
  const button = Number(document.documentElement.dataset.button ?? 1);
  const id = (seat: number) => `p${seat}`;
  const order = Array.from({ length: 9 }, (_, i) => ((button - 1 + i) % 9) + 1);
  const built = buildReplay(
    replayInputFromRow({
      hand_number: 78,
      game_variant: 'nlh',
      small_blind: 1,
      big_blind: 2,
      pot_size: 1090,
      button_seat: button,
      players: order.map((seat) => ({
        userId: id(seat),
        username: `Player${seat}`,
        seat,
        stack: 1000,
        cards: [],
      })),
      actions: [
        { seat: button, userId: id(button), action: 'raise', amount: 10, stage: 'preflop' },
        ...order.slice(1).map((seat) => ({
          seat,
          userId: id(seat),
          action: 'call',
          amount: 10,
          stage: 'preflop',
        })),
        {
          seat: button,
          userId: id(button),
          action: 'all_in',
          amount: 990,
          stage: 'preflop',
        },
      ],
      winners: [{ userId: id(button), amount: 1090, potIndex: 0 }],
    })
  );
  // A player is his portrait and his plate: without art the check has half of him.
  return {
    ...built,
    players: built.players.map((player) => ({
      ...player,
      avatarUrl: 'http://chips.fixture/avatars/table/vip_wolf@2x.webp',
    })),
  };
};

// Built once: a new model rewinds the replay.
const nineHanded = surface === 'shared-replay-nine' ? nine() : model;

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    {surface === 'table' ? (
      <Table />
    ) : (
      /* A replay is opened inside a dialog, so the click has to work in one. */
      <div role="dialog" aria-label="Hand Replay">
        <HandReplay
          source={{
            model: surface === 'shared-replay-nine' ? nineHanded : model,
            tableName: 'Fixture',
            handNumber: 77,
            ...(surface?.startsWith('shared-replay') ? { sharedTable: null } : null),
          }}
        />
      </div>
    )}
  </ToastProvider>
);
