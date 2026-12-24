import type { Plugin } from 'vite';
export function sharedCssFirst(listed: readonly string[], own: readonly string[]): string[];
export function sharedCssFirstPlugins(): Plugin[];
