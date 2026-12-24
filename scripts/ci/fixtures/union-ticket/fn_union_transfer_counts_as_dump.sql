CREATE OR REPLACE FUNCTION public.fn_union_transfer_counts_as_dump(p_ct chip_transactions)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT p_ct.from_user_id IS NOT NULL AND p_ct.to_user_id IS NOT NULL
     AND p_ct.transaction_type NOT IN ('agent_to_player_transfer','rakeback','buyin','cashout',
       -- A club bank claim or send names the owner as the face of the bank
       -- (2026-10-12, 2026-10-16): not a player transfer.
       'club_bank_claim','club_bank_send',
       -- A CASHOUT TO YOUR OWN AGENT IS NOT A CHIP DUMP (20261118165323): the
       -- cashier's documents move a player's cashout to the club's cashier
       -- (the assigned agent, or the owner or agent who approved it). They are
       -- the cashout itself, which was always excluded as 'cashout'.
       'cashout_request_escrow','cashout_approved','cashout_denied')
     -- An agent sending to a player is the agent route, not a dump.
     AND NOT EXISTS (SELECT 1 FROM public.agents a
                      WHERE a.user_id = p_ct.from_user_id AND a.club_id = p_ct.club_id)
     -- The agent credit route (an agent claiming credit back, and any other
     -- movement to the agent the club assigned this player) is not a dump.
     AND NOT EXISTS (SELECT 1 FROM public.club_members m
                      WHERE m.user_id = p_ct.from_user_id AND m.club_id = p_ct.club_id
                        AND m.agent_id = p_ct.to_user_id)
     AND (p_ct.metadata->>'assigned_agent_id') IS DISTINCT FROM p_ct.to_user_id::text
$function$
