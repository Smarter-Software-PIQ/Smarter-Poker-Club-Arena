import { jsx as arenaJsx, jsxs as arenaJsxs } from '../arenaDisplay/jsx-runtime';
import { rewardProps } from './translate';
export { Fragment } from '../arenaDisplay/jsx-runtime';
export type { JSX } from '../arenaDisplay/jsx-runtime';
export const jsx: typeof arenaJsx = (type, props, key) =>
  arenaJsx(type, rewardProps(type, props), key);
export const jsxs: typeof arenaJsxs = (type, props, key) =>
  arenaJsxs(type, rewardProps(type, props), key);
