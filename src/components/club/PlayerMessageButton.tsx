import { useNavigate } from 'react-router-dom';

/** Open the same private composer as Friends. A Cashier tap must never select a recipient. */
export function PlayerMessageButton({
  viewerId,
  playerId,
  name,
}: {
  viewerId?: string;
  playerId: string | null;
  name: string;
}) {
  const navigate = useNavigate();
  if (!viewerId || !playerId || viewerId.toLowerCase() === playerId.toLowerCase()) return null;
  return (
    <button
      type="button"
      className="player-message"
      aria-label={`Message ${name}`}
      onClick={(event) => {
        event.stopPropagation();
        navigate(`/messages?compose=${encodeURIComponent(playerId)}`);
      }}
    >
      Message
    </button>
  );
}
