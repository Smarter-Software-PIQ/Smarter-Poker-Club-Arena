/* The real chips / BB switch on the real table, tournament dock and replays.
   Only the saved settings are stood in for, by state that starts where a new
   player starts: chips, and asked first. */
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
  const [askFirst, setAskFirst] = useState(true);
  const toggle = () => setShowBB((bb) => !bb);
  const { handlers, prompt } = useChipDisplaySwitch({
    showBB,
    askFirst,
    onSwitch: toggle,
    onStopAsking: () => setAskFirst(false),
  });
  return (
    <>
      <Review
        chipDisplay={{ showBB, handlers, toggle }}
        tournamentDockCollapsed={false}
        tournamentDock={
          document.documentElement.dataset.tournament === 'true' ? (
            <TournamentHUD
              tournamentId="chip-display-tournament"
              collapsed={false}
              onToggleCollapsed={() => {
                document.documentElement.dataset.dockToggled = 'true';
              }}
              dockOptions={{ showStackInBB: showBB }}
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

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    {surface === 'table' ? (
      <Table />
    ) : (
      /* A replay is opened inside a dialog, so the click has to work in one. */
      <div role="dialog" aria-label="Hand Replay">
        <HandReplay
          source={{
            model,
            tableName: 'Fixture',
            handNumber: 77,
            ...(surface === 'shared-replay' ? { sharedTable: null } : null),
          }}
        />
      </div>
    )}
  </ToastProvider>
);
