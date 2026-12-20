import { useCallback, useEffect, useRef, useState } from 'react';
import {
  normalizeLobbyDesign,
  type ClubLobbyDesign,
  type LobbyDesignChoice,
} from '../../lib/clubLobbyDesign';
import { readClubLobbyDesign, saveClubLobbyDesign } from '../../services/clubLobbyDesign';
import { reportError } from '../../utils/errorReporter';
import { ClubIdentityCard } from '../club-buttons/ClubIdentityCard';
import { ClubLobbyDesignProvider } from '../lobby/ClubLobbyDesignProvider';
import {
  CASH_ART,
  CASH_GAMES,
  CASH_LAYOUTS,
  HEADER_ART,
  HEADER_LAYOUTS,
  cashDesignAttributes,
  resolveHeaderDesign,
  resolveCashDesign,
} from '../lobby/clubLobbyCatalog';
import '../lobby/ClubMembershipCard.css';
import './ClubLobbyDesigner.css';

type Props = {
  clubId: string;
  ownerId: string;
  clubName: string;
  clubNumber: number | null;
};

const defaults = normalizeLobbyDesign(null);
const previewOnly = () => undefined;

// Render the real membership plate in an isolated context. The sample is inert:
// no invites, clipboard access, balance reads, or table preloads from Settings.
function Preview({
  design,
  header,
  game,
  clubName,
  clubNumber,
}: Pick<Props, 'clubName' | 'clubNumber'> & {
  design: ClubLobbyDesign;
  header: boolean;
  game: string;
}) {
  const sample = CASH_GAMES.find((option) => option.id === game) ?? CASH_GAMES[0];
  const data = game ? design : { ...design, games: {} };
  return (
    <div className="lobby-designer__preview" inert>
      {header ? (
        <ClubLobbyDesignProvider design={design}>
          <ClubIdentityCard
            clubName={clubName}
            clubId={clubNumber ?? '-'}
            pokerAlias="Player"
            playerId="12345"
            playersPlaying={12}
            onShare={previewOnly}
            onCopyPlayerId={previewOnly}
            wallet={
              <span className="lobby-player-wallet">
                <svg
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  aria-hidden="true"
                >
                  <path d="M3 7V5.5L17 2.8c1-.2 1.5.3 1.5 1.2v3" />
                  <rect x="3" y="7" width="18" height="13" rx="2" />
                  <circle cx="17.5" cy="13.5" r="1" fill="currentColor" />
                </svg>
                <span>Player Wallet Balance</span>
                <strong>100.00</strong>
                <span>›</span>
              </span>
            }
          />
        </ClubLobbyDesignProvider>
      ) : (
        <div className="lobby-designer__panorama" {...cashDesignAttributes(data, sample.id)}>
          {sample.label}
        </div>
      )}
    </div>
  );
}

export default function ClubLobbyDesigner({ clubId, ownerId, clubName, clubNumber }: Props) {
  const [saved, setSaved] = useState<ClubLobbyDesign | null>(null);
  const [draft, setDraft] = useState(defaults);
  const [header, setHeader] = useState(true);
  const [game, setGame] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const mounted = useRef(false);

  // The host keys the entire editor by signed-in player and club. Only a
  // confirmed read replaces the draft, including a deliberate reload.
  const run = useCallback(
    async (write?: { saved: ClubLobbyDesign; draft: ClubLobbyDesign }) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setError('');
      setNotice('');
      try {
        const next = write
          ? await saveClubLobbyDesign(clubId, ownerId, write.saved, write.draft)
          : await readClubLobbyDesign(clubId);
        if (!mounted.current) return;
        setSaved(next);
        setDraft(next);
        if (write) setNotice('Lobby Design Saved');
      } catch (failure) {
        reportError(failure, 'ClubLobbyDesigner.' + (write ? 'save' : 'load'));
        if (mounted.current)
          setError(
            write
              ? 'Save Not Confirmed. Reload The Latest Design Before Saving Again.'
              : 'Could Not Load Lobby Design.'
          );
      } finally {
        lock.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [clubId, ownerId]
  );
  useEffect(() => {
    mounted.current = true;
    void run();
    return () => {
      mounted.current = false;
    };
  }, [run]);

  const dirty = saved && JSON.stringify(saved) !== JSON.stringify(draft);
  const choice = header ? draft.header : game ? (draft.games[game] ?? {}) : draft.cash;
  const layout = header
    ? resolveHeaderDesign(draft.header).layout
    : resolveCashDesign(draft, game).layout;
  const art = header
    ? resolveHeaderDesign(draft.header).art
    : (choice.art ?? draft.cash.art ?? 'auto');
  const update = (next: ClubLobbyDesign) => {
    setNotice('');
    setDraft(normalizeLobbyDesign(next));
  };
  function change(value: LobbyDesignChoice) {
    if (header) update({ ...draft, header: value });
    else if (game) update({ ...draft, games: { ...draft.games, [game]: value } });
    else update({ ...draft, cash: value });
  }
  const count = Object.keys(draft.games).length;
  return (
    <div className="lobby-designer" aria-busy={busy}>
      {saved && (
        <>
          <div className="arena-switch" role="group" aria-label="Lobby Area">
            <button type="button" aria-pressed={header} onClick={() => setHeader(true)}>
              Header
            </button>
            <button type="button" aria-pressed={!header} onClick={() => setHeader(false)}>
              Cash Games
            </button>
          </div>
          {!header && (
            <>
              <select
                className="arena-ops-well"
                aria-label="Cash Game"
                value={game}
                onChange={(e) => setGame(e.target.value)}
              >
                <option value="">All Games · Default</option>
                {CASH_GAMES.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                    {draft.games[item.id] ? ' · Custom' : ''}
                  </option>
                ))}
              </select>
              <p>
                {game
                  ? draft.games[game]
                    ? 'Custom Settings For This Game Only.'
                    : 'This Game Uses Your Cash Defaults.'
                  : count
                    ? `${count} Custom ${count === 1 ? 'Game Keeps Its' : 'Games Keep Their'} Own Choices.`
                    : 'Choose A Game To Give It Its Own Look.'}
              </p>
            </>
          )}
          <h3 className="arena-section-title">
            {header ? 'Header Preview' : 'Cash Banner Preview'}
            <small>Sample Data</small>
          </h3>
          <Preview
            design={draft}
            header={header}
            game={game}
            clubName={clubName}
            clubNumber={clubNumber}
          />
          <div className="arena-switch" role="group" aria-label="Layout">
            {(header ? HEADER_LAYOUTS : CASH_LAYOUTS).map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={layout === item.id}
                disabled={busy}
                onClick={() => {
                  if (item.id !== layout) change({ ...choice, layout: item.id });
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div
            className="arena-switch lobby-designer__gallery"
            role="group"
            aria-label="Background Image"
          >
            {(header ? HEADER_ART : CASH_ART).map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={art === item.id}
                onClick={() => {
                  if (item.id !== art) change({ ...choice, art: item.id });
                }}
              >
                {item.src ? (
                  <span
                    style={
                      header
                        ? { backgroundImage: `url("${item.src}")` }
                        : cashDesignAttributes({ ...defaults, cash: { art: item.id } }, '').style
                    }
                  />
                ) : (
                  <span className="lobby-designer__auto">
                    {CASH_ART.slice(1, 4).map((image) => (
                      <i key={image.id} style={{ backgroundImage: `url("${image.src}")` }} />
                    ))}
                  </span>
                )}
                {item.label}
              </button>
            ))}
          </div>
          {!header && game && draft.games[game] && (
            <div className="arena-switch">
              <button type="button" disabled={busy} onClick={() => change({})}>
                Use Cash Defaults For This Game
              </button>
            </div>
          )}
          <div className="arena-switch arena-ops-primary">
            <button
              type="button"
              disabled={busy || !dirty || !!error}
              onClick={() => void run({ saved, draft })}
            >
              Save Design
            </button>
            <button type="button" disabled={busy || !dirty} onClick={() => update(saved)}>
              Discard Edits
            </button>
            <button
              type="button"
              disabled={busy || JSON.stringify(draft) === JSON.stringify(defaults)}
              onClick={() => update(defaults)}
            >
              Reset All
            </button>
          </div>
        </>
      )}
      {error ? (
        <>
          <p role="alert">{error}</p>
          <div className="arena-switch">
            <button type="button" onClick={() => void run()}>
              {dirty ? 'Discard Edits And Reload' : 'Reload Design'}
            </button>
          </div>
        </>
      ) : (
        <p role="status">
          {busy
            ? saved
              ? 'Saving Design...'
              : 'Loading Design...'
            : dirty
              ? 'Unsaved Changes · Save Design To Apply To This Club.'
              : notice || 'Only This Club Changes When You Save.'}
        </p>
      )}
    </div>
  );
}
