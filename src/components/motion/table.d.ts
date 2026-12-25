import type { DealFrame } from '../table/DealAnimation';
export function bezel(el: HTMLElement): void;
export function flash(
  el: HTMLElement,
  n: number,
  size: number,
  delay?: number,
  fire?: boolean
): void;
export function winning(el: HTMLElement, value: string, epoch: number): () => void;
export const DEAL_CARD: { bodyFront: number; back: number };
export function dealCamera(w: number, h: number): import('three').PerspectiveCamera;
export function pitch(el: HTMLElement, frame: DealFrame, url: string, epoch: number): () => void;
