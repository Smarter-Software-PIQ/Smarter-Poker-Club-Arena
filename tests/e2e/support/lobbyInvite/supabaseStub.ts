/** The two doors the invite popup uses, answering as the database does; everything else is empty. */
export const ME = 'a0000000-0000-4000-8000-000000000002';
export const CLUB = 'b0000000-0000-4000-8000-000000000001';
export const UPLINE = 'a0000000-0000-4000-8000-000000000007';
export const DOWNLINE = 'a0000000-0000-4000-8000-000000000008';

declare global {
  interface Window {
    __lobby: { did: string[]; rpc: { name: string; args: Record<string, unknown> }[] };
  }
}
window.__lobby ??= { did: [], rpc: [] };

const answer = (name: string, args: Record<string, unknown>) => {
  if (name === 'fn_game_invite_contacts')
    return {
      ok: true,
      contacts: [
        { id: UPLINE, source: 'upline', depth: 1, online: true, username: 'AgentAce' },
        { id: DOWNLINE, source: 'downline', depth: 1, online: true, username: 'RiverRita' },
      ],
    };
  if (name === 'fn_profile_presence')
    return (args.p_user_ids as string[]).map((user_id) => ({ user_id, is_online: true }));
  if (name === 'fn_send_game_invites') {
    const ids = args.p_recipient_ids as string[];
    return {
      ok: true,
      sent: ids.length,
      seen_later: 0,
      results: ids.map((user_id) => ({ user_id, status: 'sent' })),
    };
  }
  return null;
};

const query = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, key) =>
      key === 'then'
        ? (done: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(done)
        : () => query(),
  });
const channel = { on: () => channel, subscribe: () => channel, unsubscribe: () => undefined };

export const supabase = {
  from: () => query(),
  rpc: (name: string, args: Record<string, unknown> = {}) => {
    window.__lobby.rpc.push({ name, args });
    return Promise.resolve({ data: answer(name, args), error: null });
  },
  channel: () => channel,
  removeChannel: () => undefined,
  auth: {
    getSession: () => Promise.resolve({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
};
export default supabase;
export const getAuthUser = () => Promise.resolve({ data: { user: { id: ME } }, error: null });
