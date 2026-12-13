/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  Avatar Display Utilities
 * ═══════════════════════════════════════════════════════════════════════════════
 * Resolves avatar URLs through the single canonical Shadow Ninja fallback chain.
 */

import { getAvatarWithFallback } from './avatarGenerator';

/**
 * Resolve an avatar URL for display, normalizing library/table paths,
 * upgrading legacy letter-monogram SVGs, and defaulting to Shadow Ninja.
 * @param url - The user's avatar_url from the database
 * @param fallbackId - A unique ID (user_id) retained for call-site compatibility
 */
export function resolveAvatarDisplay(url?: string | null, fallbackId?: string): string {
  return getAvatarWithFallback(url, fallbackId || 'anon', 'Player');
}

/**
 * Get initials from a display name for non-avatar text placeholders.
 * @param name - Display name or username
 * @returns 1-2 character initials string
 */
export function getInitials(name?: string | null): string {
  if (!name || !name.trim()) return '?';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return parts[0][0].toUpperCase();
}
