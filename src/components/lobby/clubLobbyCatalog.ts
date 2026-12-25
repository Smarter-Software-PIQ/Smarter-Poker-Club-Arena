import type { CSSProperties } from 'react';
import { CASH_VARIANTS, cashTemplateVariantAvailable } from '../../config/cashGames';
import type { ClubLobbyDesign, LobbyDesignChoice } from '../../lib/clubLobbyDesign';
import { FIXED_LIMIT_GAME_NAMES, FIXED_LIMIT_VARIANT_ORDER } from '../../lib/fixedLimitNames';
import { libraryScenes } from '../tournament/mttScenes';
import crown from './console-art/membership.webp';
import skyline from './console-art/membership-skyline.webp';
import royal from './console-art/membership-royal.webp';
import obsidianSpade from './console-art/membership-obsidian-spade.webp';
import jadeDragon from './console-art/membership-jade-dragon.webp';
import neonPalms from './console-art/membership-neon-palms.webp';
import silverWolf from './console-art/membership-silver-wolf.webp';
import velvetRose from './console-art/membership-velvet-rose.webp';
import goldenEagle from './console-art/membership-golden-eagle.webp';
import midnightYacht from './console-art/membership-midnight-yacht.webp';
import violetDiamond from './console-art/membership-violet-diamond.webp';
import samurai from './console-art/membership-samurai.webp';
import pearlCoast from './console-art/membership-pearl-coast.webp';
import strip from './console-art/vegas-strip.webp';
import fountains from './console-art/vegas-fountains.webp';
import lounge from './console-art/vegas-lounge.webp';
import suite from './console-art/vegas-suite.webp';
import blue from './console-art/sit-blue.webp';
import green from './console-art/sit-green.webp';

export const HEADER_LAYOUTS = [
  { id: 'signature', label: 'Signature' },
  { id: 'centered', label: 'Centered' },
  { id: 'compact', label: 'Compact' },
] as const;

export const HEADER_ART = [
  { id: 'membership', label: 'Crown', src: crown },
  { id: 'membership-skyline', label: 'Skyline', src: skyline },
  { id: 'membership-royal', label: 'Royal', src: royal },
  { id: 'membership-obsidian-spade', label: 'Obsidian Spade', src: obsidianSpade },
  { id: 'membership-jade-dragon', label: 'Jade Dragon', src: jadeDragon },
  { id: 'membership-neon-palms', label: 'Neon Palms', src: neonPalms },
  { id: 'membership-silver-wolf', label: 'Silver Wolf', src: silverWolf },
  { id: 'membership-velvet-rose', label: 'Velvet Rose', src: velvetRose },
  { id: 'membership-golden-eagle', label: 'Golden Eagle', src: goldenEagle },
  { id: 'membership-midnight-yacht', label: 'Midnight Yacht', src: midnightYacht },
  { id: 'membership-violet-diamond', label: 'Violet Diamond', src: violetDiamond },
  { id: 'membership-samurai', label: 'Samurai', src: samurai },
  { id: 'membership-pearl-coast', label: 'Pearl Coast', src: pearlCoast },
] as const;

export const CASH_LAYOUTS = [
  { id: 'panorama', label: 'Panorama' },
  { id: 'centered', label: 'Centered' },
  { id: 'compact', label: 'Compact' },
] as const;

// Only the scenery on the right of these tournament panoramas belongs on a
// cash banner. Use the same crop for the editor, thumbnails and live cards.
const landscapes = [
  ['003', 'Mountain Sunrise'],
  ['004', 'Sunset Cruise'],
  ['010', 'Sunrise Valley'],
  ['014', 'Vineyard'],
  ['020', 'Northern Lights'],
  ['090', 'Open Water'],
] as const;

export const CASH_ART = [
  { id: 'auto', label: 'Match Game', src: '' },
  { id: 'vegas-strip', label: 'The Strip', src: strip },
  { id: 'vegas-fountains', label: 'Fountains', src: fountains },
  { id: 'vegas-lounge', label: 'Sky Lounge', src: lounge },
  { id: 'vegas-suite', label: 'Penthouse', src: suite },
  { id: 'sit-blue', label: 'Blue Room', src: blue },
  { id: 'sit-green', label: 'Green Room', src: green },
  ...landscapes.map(([number, label]) => ({
    id: 'library-' + number,
    label,
    src: libraryScenes[Number(number) - 1],
  })),
] as const;

// Stable format keys let a new club design its board before its first table.
// A different stake, table move or sort order must not reset an override.
export const CASH_GAMES = [
  ...CASH_VARIANTS.filter(({ id }) => cashTemplateVariantAvailable('madness', id)).map(
    ({ id, label }) => ({ id: 'lightning-' + id, label: 'Lightning ' + label })
  ),
  ...CASH_VARIANTS.filter(({ id }) => !FIXED_LIMIT_VARIANT_ORDER.includes(id)).map(
    ({ id, label }) => ({ id, label: 'Classic ' + label })
  ),
  ...FIXED_LIMIT_VARIANT_ORDER.map((id) => ({ id, label: FIXED_LIMIT_GAME_NAMES[id] })),
];

function findChoice<T extends { id: string }>(choices: readonly T[], id?: string) {
  return choices.find((choice) => choice.id === id);
}

export function resolveHeaderDesign(choice?: LobbyDesignChoice) {
  return {
    layout: (findChoice(HEADER_LAYOUTS, choice?.layout) ?? HEADER_LAYOUTS[0]).id,
    art: (findChoice(HEADER_ART, choice?.art) ?? HEADER_ART[0]).id,
  };
}

export function headerDesignAttributes(choice?: LobbyDesignChoice) {
  const { layout, art } = resolveHeaderDesign(choice);
  const image = findChoice(HEADER_ART, art)!;
  return {
    'data-header-layout': layout,
    'data-header-art': art,
    style: { backgroundImage: `url("${image.src}")` },
  };
}

export function resolveCashDesign(design: ClubLobbyDesign, game: string, fallbackArt?: string) {
  const choice = findChoice(CASH_GAMES, game) ? design.games[game] : undefined;
  const layout =
    findChoice(CASH_LAYOUTS, choice?.layout) ?? findChoice(CASH_LAYOUTS, design.cash.layout);
  const art = findChoice(CASH_ART, choice?.art) ?? findChoice(CASH_ART, design.cash.art);
  const fallback = findChoice(CASH_ART, fallbackArt);
  const defaultArt = game.startsWith('lightning-')
    ? game === 'lightning-nlh'
      ? 'vegas-strip'
      : 'vegas-fountains'
    : 'vegas-suite';
  return {
    layout: (layout ?? CASH_LAYOUTS[0]).id,
    art: art?.src ? art.id : fallback?.src ? fallback.id : defaultArt,
  };
}

export function cashDesignAttributes(design: ClubLobbyDesign, game: string, fallbackArt?: string) {
  const { layout, art } = resolveCashDesign(design, game, fallbackArt);
  const image = findChoice(CASH_ART, art)!;
  const landscape = art.startsWith('library-');
  return {
    'data-board-scene': art,
    'data-cash-layout': layout,
    style: {
      '--panorama': `url("${image.src}")`,
      '--scene-size': landscape ? '170% auto' : '100% 100%',
      '--scene-position': landscape ? 'right center' : 'center',
    } as CSSProperties,
  };
}
