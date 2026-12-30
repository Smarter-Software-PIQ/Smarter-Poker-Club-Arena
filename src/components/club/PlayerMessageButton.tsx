import { useInTabLobby } from '../../context/InTabLobbyContext';
import { masterBus } from '../../core/MasterBus';
import { mayLeaveCurrentPage } from '../../lib/navigationGuard';
import { leaveForHub } from '../../lib/openExternal';

/** Open the selected player’s private conversation. A Cashier tap must never select a recipient. */
export function PlayerMessageButton({
  viewerId,
  playerId,
  name,
}: {
  viewerId?: string;
  playerId: string | null;
  name: string;
}) {
  const inTab = useInTabLobby();
  if (!viewerId || !playerId || viewerId.toLowerCase() === playerId.toLowerCase()) return null;
  return (
    <button
      type="button"
      className="player-message"
      aria-label={`Message ${name}`}
      onClick={(event) => {
        event.stopPropagation();
        if (!mayLeaveCurrentPage()) return;
        // The /messages redirect goes Back after opening a tab, undoing the
        // table host's navigation from a player record. Give the host one destination.
        const path = `/hub/messenger?recipientId=${encodeURIComponent(playerId)}`;
        if (inTab?.openHub(path)) return;
        if (Number(document.body.dataset.caLiveTables) > 0) {
          masterBus.emit('OPEN_HUB_TAB', { path, requestedBy: viewerId });
          return;
        }
        leaveForHub(path);
      }}
    >
      Message
    </button>
  );
}
