import type { ReactNode, ReactElement } from 'react';
export const pickClass: string;
export function Board(props: {
  enabled: boolean;
  children: ReactNode;
  player: string;
  status: ReactNode;
  selected: number | null;
}): ReactElement;
export function Artwork(props: { open: boolean }): ReactElement;
export function Award(props: {
  award: { amount: number; rank: number; player: string; unit: string };
}): ReactElement;
