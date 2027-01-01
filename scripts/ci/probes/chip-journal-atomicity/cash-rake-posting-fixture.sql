-- Local to the journal and deferred settlement proofs. The shared fixture is also loaded by probes
-- with a different rake_attributions schema. A weighted hand must reach the
-- real journal fault through a valid source and two real player postings.
CREATE TABLE public.club_table_rake_totals(
 club_id uuid, table_id uuid, rake_collected numeric, bbj_contribution numeric,
 hands bigint, updated_at timestamptz, PRIMARY KEY(club_id,table_id)
);
CREATE TABLE public.rake_attributions(
 hand_id uuid,player_id uuid,rake_amount numeric,rake_record_id uuid,
 table_id uuid,club_id uuid,gross_contribution numeric,returned_uncalled numeric,
 eligible_contribution numeric,contribution_weight numeric,weighted_rake_credit numeric,
 bbj_attributed_contribution numeric,rake_method text,PRIMARY KEY(hand_id,player_id)
);
