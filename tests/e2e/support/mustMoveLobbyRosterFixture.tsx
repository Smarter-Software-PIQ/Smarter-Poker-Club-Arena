import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '../../../src/components/common/Toast';
import { MustMoveLobbyModal } from '../../../src/components/table/MustMoveLobbyModal';

/** The real lobby, reading the game the cases answer fn_cash_game_lobby with. */
createRoot(document.getElementById('root')!).render(
  <MemoryRouter>
    <ToastProvider>
      <MustMoveLobbyModal
        isOpen
        gameId="fixture-game"
        currentTableId="main-2"
        canKickPlayers={document.body.dataset.lobbyKick === 'true'}
        onClose={() => {}}
      />
    </ToastProvider>
  </MemoryRouter>
);
