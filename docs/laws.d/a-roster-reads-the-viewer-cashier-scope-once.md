# tests/a-roster-reads-the-viewer-cashier-scope-once.law.test.ts

Player Management reads ca_club_roster_rows and its summary counts read
ca_club_members_summary. Both asked fn_club_cashier_scope once for every
member row, and an agent also paid fn_can_read_club_member_data for every
member, an upward walk of the agent chain with a definer activity check on
each hop. Neither definer function can be inlined, so a 500-member club spent
about 145 ms on the scope alone and a KINGS CLUB agent waited about 650 ms for
two rows. The member filter coalesce(cm.status, 'approved') IN (...) has no
statistics, so the planner guessed 3 members for 502 and rescanned the access,
wallet and fee sets once per member. Migration
20261217194820_a_roster_reads_the_viewer_cashier_scope_once asks the scope
once into v_downline_scope, builds an agent's readable set once with
fn_club_viewer_downline_member_ids (the same active chain, 20 hops, plus the
viewer; checked against the per-row reader for all 71 agents of the three
union clubs over every member with no difference), and filters on the plain
column predicate. The law pins the preimage-checked patch, the helper's chain
and its closed grants, the live proofs, and stops any later redefinition of
either reader from asking the viewer's scope or access per member again or
filtering on a coalesced status.
