import { jsxDEV as arenaJsxDEV } from '../arenaDisplay/jsx-dev-runtime';
import { rewardProps } from './translate';
export { Fragment } from '../arenaDisplay/jsx-dev-runtime';
export type { JSX } from '../arenaDisplay/jsx-dev-runtime';
export const jsxDEV: typeof arenaJsxDEV = (type, props, key, isStaticChildren, source, self) =>
  arenaJsxDEV(type, rewardProps(type, props), key, isStaticChildren, source, self);
