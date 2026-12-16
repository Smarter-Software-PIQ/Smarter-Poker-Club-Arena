// Both keyed writers check for a prior receipt before running the insert
// triggers. Only an exact, applicable trigger rollback proves non-creation.
// Authentication, missing functions, and ambiguous receipts stay pending.
export function mttCreateRefusal(
  kind: 'event' | 'schedule',
  payload: Record<string, unknown>,
  error: { code?: string; message?: string },
  staged = false
): string | undefined {
  const { code, message } = error;
  // This refusal is raised on insert, after keyed receipt recovery. A staged
  // request may also have an unresolved seal, so preserve its intent.
  if (!staged && code === '42501' && message === 'mtt_operator_permission_denied')
    return 'Check Tournament Permissions With The Owner Before Trying Again.';
  if (kind === 'event') {
    if (payload.mttEntryHash && code === '42501' && message === 'private_mtt_creation_unavailable')
      return 'Private Entry Is Unavailable For This Event. Choose An Eligible Standalone Club Or Remove The Entry Code.';
    if (
      payload.satelliteTargetId &&
      code === '22023' &&
      message === 'private_mtt_cannot_receive_satellites'
    )
      return 'Choose A Satellite Target Without A Private Entry Code.';
  }
  if (!payload.mttArtwork) return;
  if (code === '42501') {
    if (message === 'branding_default_locked')
      return 'The Owner Locked The Default Design. Select Clear All Artwork To Use The Default.';
    if (message === 'branding_editor_restricted')
      return 'Custom Designs Are Restricted. Select Clear All Artwork Or Contact The Owner.';
    if (
      (kind === 'schedule' && message === 'fixed_board_artwork_locked') ||
      (kind === 'event' && message === 'mtt_artwork_locked')
    )
      return 'Custom Artwork Is Unavailable Here. Select Clear All Artwork To Continue.';
  }
  if (
    (code === '22023' && message === 'invalid_mtt_artwork') ||
    (kind === 'event' && code === 'P0001' && message === 'invalid_mtt_artwork_scope')
  )
    return 'This Design Cannot Be Used Here. Change The Design Or Select Clear All Artwork.';
}
