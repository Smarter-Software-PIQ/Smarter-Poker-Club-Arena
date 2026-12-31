/**
 * CREATING A CUSTOM AVATAR IS OFF (Dan, 2026-12-31): "just hide the custom avatar
 * creation for now. it has too many bugs and is too expensive to run. Hid it
 * everywhere it currently exists so nobody has access to it".
 *
 * Saved portraits keep working. The World Hub routes that pay for each picture refuse
 * on their own switch (CUSTOM_AVATAR_CREATION_OPEN, src/content/product/passes.mjs
 * there), so turning this on alone brings back a button that cannot make anything.
 * Pinned by tests/custom-avatar-creation-is-off.law.test.tsx.
 */
export const CUSTOM_AVATAR_CREATION_OPEN: boolean = false;
