/** Generate a high entropy invite password. Only its fingerprint belongs in a creation intent. */
export function newMttCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    (256 + b).toString(16).slice(1)
  )
    .join('')
    .toUpperCase();
}
export async function mttEntryHash(code: string) {
  if (!/^[A-F0-9]{32}$/.test(code)) throw new Error('Generate A New Entry Code.');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return Array.from(new Uint8Array(digest), (b) => (256 + b).toString(16).slice(1)).join('');
}
