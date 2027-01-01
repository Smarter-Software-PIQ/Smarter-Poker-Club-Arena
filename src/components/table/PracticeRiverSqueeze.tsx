import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { getSnapshot } from '../../hooks/useTableSettings';
import { cardWords } from '../../utils/cardWords';
import { RiverPractice, type Card } from './CommunityCards';
import type { RiverOptions } from './riverPreferences';
import './PracticeRiverSqueeze.css';

// Samples are local and unrelated to the dealer, the board and the player's cards.
const groups = {
  'Any Card': 'A23456789TJQK',
  'Ace, Two Or Three': 'A23',
  'Four Or Five': '45',
  'Six, Seven Or Eight': '678',
  'Nine Or Ten': '9T',
  'Face Card': 'JQK',
};
type SampleGroup = keyof typeof groups;

function sample(group: SampleGroup, index: number): Card {
  const ranks = groups[group];
  const suits = ['h', 'd', 's', 'c'] as const;
  return {
    rank: ranks[index % ranks.length] as Card['rank'],
    suit: suits[(index + Math.floor(index / ranks.length)) % suits.length],
  };
}

interface Rehearsal {
  card: Card;
  options: RiverOptions;
  cardBack: string;
  surface: HTMLDivElement;
}

// Keep the production pointer target inside the settings sheet. A practice
// card never floats above another table, enters the engine or spends a pass.
export function PracticeRiverSqueeze({ options }: { options: RiverOptions }) {
  const [group, setGroup] = useState<SampleGroup>('Any Card');
  const [round, setRound] = useState<Rehearsal | null>(null);
  const [answer, setAnswer] = useState('');
  // Step through every rank and suit before repeating. A player can
  // practice each distinct hint without random repeats.
  const samples = useRef<Partial<Record<SampleGroup, number>>>({});
  const surface = useRef<HTMLDivElement>(null);
  const play = useRef<HTMLButtonElement>(null);
  const finish = useCallback(() => {
    if (round) setAnswer(cardWords(round.card));
    setRound(null);
  }, [round]);

  useLayoutEffect(() => {
    if (!round) return;
    const button = play.current;
    const host = round.surface.querySelector<HTMLElement>('[role="button"]');
    host?.focus({ preventScroll: true });
    round.surface.scrollIntoView?.({ block: 'nearest' });
    const cancel = () => setRound(null);
    document.addEventListener('visibilitychange', cancel);
    window.addEventListener('pagehide', cancel);
    return () => {
      document.removeEventListener('visibilitychange', cancel);
      window.removeEventListener('pagehide', cancel);
      if (host && document.activeElement === host) button?.focus({ preventScroll: true });
    };
  }, [round]);

  return (
    <div className="river-practice">
      <label>
        Practice Card
        <select
          value={group}
          disabled={!!round}
          onChange={(event) => {
            setAnswer('');
            setGroup(event.target.value as SampleGroup);
          }}
        >
          {Object.keys(groups).map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <p>Private Practice · No Chips Or Pass Required</p>
      <div className="river-practice__surface" ref={surface} hidden={!round}>
        {round && (
          <RiverPractice
            options={round.options}
            card={round.card}
            cardBack={round.cardBack}
            surface={round.surface}
            close={finish}
          />
        )}
      </div>
      <div className="river-practice__result" role="status">
        {answer}
      </div>
      <button
        ref={play}
        aria-label={round || answer ? undefined : 'Practice River Squeeze'}
        type="button"
        onClick={(event) => {
          if (round) {
            setRound(null);
            return;
          }
          if (!surface.current) return;
          const theme = event.currentTarget.closest('[data-cards-theme]');
          setAnswer('');
          const index = samples.current[group] ?? 0;
          samples.current[group] = index + 1;
          setRound({
            card: sample(group, index),
            surface: surface.current,
            cardBack: theme?.getAttribute('data-cards-theme') || getSnapshot().cardBack,
            options,
          });
        }}
      >
        {round ? 'Stop Practice' : answer ? 'Peel Again' : 'Practice A Peel'}
      </button>
    </div>
  );
}
