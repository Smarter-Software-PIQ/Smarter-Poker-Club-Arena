\set ON_ERROR_STOP on
-- Synthetic World Hub recorded ICM export from test_compile_inputs.py at a165354c829.
-- 1,325 identical trailing elements per vector are expanded in the fixture only.
-- This is a wire compatibility fixture, never a production solve or approval.
DO $test$
DECLARE
 n jsonb := $node${
  "action_evs_bb": {
    "b10": [
      0.5
    ],
    "b20": [
      0.75
    ],
    "b80": [
      0.0
    ],
    "c": [
      0.25
    ]
  },
  "action_specs": {
    "b10": {
      "all_in": false,
      "family": "bet",
      "size_unit": "pot_fraction",
      "size_value": 0.41666667
    },
    "b20": {
      "all_in": false,
      "family": "bet",
      "size_unit": "pot_fraction",
      "size_value": 0.83333333
    },
    "b80": {
      "all_in": true,
      "family": "all_in",
      "size_unit": "all_in",
      "size_value": null
    },
    "c": {
      "all_in": false,
      "family": "check",
      "size_unit": "none",
      "size_value": null
    }
  },
  "complete_public_state": {
    "acting_solver_player": 1,
    "board": "AsKd7c",
    "chips_per_bb": 4,
    "contributions_chips": [
      0,
      0
    ],
    "current_target_chips": 0,
    "last_full_raise_increment_chips": 4,
    "minimum_raise_target_chips": 4,
    "node": "r:0:c",
    "positions": [
      "BB",
      "BTN"
    ],
    "pot_chips": 24,
    "public_history": [
      {
        "family": "check",
        "position": "BB",
        "solver_player": 0,
        "street": "flop",
        "target_chips": 0
      }
    ],
    "remaining_chips": [
      80,
      80
    ],
    "root_behind_chips": [
      80,
      80
    ],
    "root_board": "AsKd7c",
    "root_pot_chips": 24,
    "schema": "smarter-poker.pio-complete-public-state.v1",
    "stack_semantics": "solver-effective-behind-at-root",
    "street": "flop",
    "table_size": 5,
    "to_call_chips": 0,
    "total_spent_chips": [
      0,
      0
    ],
    "utility": {
      "icm_model": {
        "ip_stack_chips": 80,
        "model_id": "fixture.recorded.bubble",
        "oop_stack_chips": 80,
        "payout_per_chip": 0.1773049645390071,
        "root_pot_chips": 24,
        "source_snapshot_checksum": "51c855a285968cc16e2b2e1b4d32560d4f3cbc6dadc73c37b35f97ae3273cb85"
      },
      "icm_model_bundle_checksum": "a7527003812e79472d3a93880a9399a461b1f849726e7380e7bfbaa37288d942",
      "objective": "icm",
      "rake": [
        0,
        0
      ],
      "utility_context": "bubble"
    }
  },
  "frequencies": {
    "b10": [
      0.2
    ],
    "b20": [
      0.6
    ],
    "b80": [
      0.1
    ],
    "c": [
      0.1
    ]
  },
  "line_proof": {
    "chips_per_bb": 4,
    "effective_stack_chips": 80,
    "hero_solver_player": 1,
    "icm_source_snapshot": {
      "base64": "eyJjb250cmFjdCI6InNtYXJ0ZXItcG9rZXIuaG9yc2Utc29sdmVyLXYzMS1pY20tc25hcHNob3QudjEiLCJmaWVsZF9zdGFja3NfY2hpcHMiOls4MCw4MCwxMDAsMTIwLDE2MF0sImlwX2luZGV4IjoxLCJvb3BfaW5kZXgiOjAsInBheW91dHMiOls0My4xMiwyNC43NiwxNy45LDE0LjIyXSwicm9vdF9wb3RfY2hpcHMiOjI0LCJ1dGlsaXR5X3VuaXQiOiJwYXlvdXQifQo=",
      "checksum": "51c855a285968cc16e2b2e1b4d32560d4f3cbc6dadc73c37b35f97ae3273cb85"
    },
    "manifest_checksum": "a8ae92fcc361ee17e178d82a2d5a0d00f0adbbc6d8315ea01d7d9c4223f1c2b9",
    "preflop_aggressor_solver_player": 1,
    "preflop_line": {
      "ante_chips": 4,
      "caller": "BB",
      "open_chips": 9,
      "opener": "BTN",
      "pot_type": "srp"
    },
    "root_pot_chips": 24,
    "schema": "smarter-poker.pio-line-proof.v2",
    "table_start": {
      "big_blind_ante_chips": 4,
      "chips_per_bb": 4,
      "schema": "smarter-poker.pio-table-start.v1",
      "seats": [
        {
          "icm_field_index": 2,
          "position": "HJ",
          "starting_chips": 100
        },
        {
          "icm_field_index": 3,
          "position": "CO",
          "starting_chips": 120
        },
        {
          "icm_field_index": 1,
          "position": "BTN",
          "starting_chips": 89
        },
        {
          "icm_field_index": 4,
          "position": "SB",
          "starting_chips": 162
        },
        {
          "icm_field_index": 0,
          "position": "BB",
          "starting_chips": 93
        }
      ]
    }
  },
  "matchups": [
    1.0
  ],
  "node": "r:0:c",
  "node_context": {
    "board": "AsKd7c",
    "depth_bucket": 20,
    "facing_actor_total_chips": null,
    "facing_kind": "none",
    "facing_size_bucket": "none",
    "facing_target_chips": null,
    "game_family": "tourney_icm",
    "hero_position": "BTN",
    "node_role": "cbet",
    "objective": "icm",
    "opponent_position": "BB",
    "pot_type": "srp",
    "street": "flop",
    "table_size": 5,
    "texture_class": "Arud",
    "utility_context": "bubble"
  },
  "policy_evs_bb": [
    0.575
  ],
  "range_bundle_checksum": "a8ceb1aa3ab7f111f764ff59ece574f62de5ad352e8589b2a3e67c8985a22d90",
  "schema": "smarter-poker.pio-policy.v4",
  "solver_ranges": {
    "IP": [
      1.0
    ],
    "OOP": [
      0.0
    ],
    "schema": "smarter-poker.pio-exact-node-ranges.v1"
  },
  "source_combo_order_checksum": "fc5724c2050172e8f2323f5f3c1e60fa344489641913a7687c38f637a3b883b3"
}$node$;
 p text[]; candidate jsonb; legacy jsonb; chip jsonb; cash jsonb; invalid jsonb;
 zeros jsonb:=to_jsonb(array_fill(0::numeric,ARRAY[1325]));
 blanks jsonb:=to_jsonb(array_fill(NULL::numeric,ARRAY[1325]));
BEGIN
 FOREACH p SLICE 1 IN ARRAY ARRAY[['solver_ranges','OOP'],['solver_ranges','IP']] LOOP
   n:=jsonb_set(n,p,(n#>p)||zeros);
 END LOOP;
 n:=jsonb_set(n,'{solver_ranges,OOP,90}','1.0');
 n:=jsonb_set(n,'{matchups}',(n->'matchups')||zeros);
 n:=jsonb_set(n,'{policy_evs_bb}',(n->'policy_evs_bb')||blanks);
 FOR p IN SELECT ARRAY[k,a] FROM unnest(ARRAY['frequencies','action_evs_bb']) k
   CROSS JOIN jsonb_object_keys(n->'action_specs') a LOOP
   n:=jsonb_set(n,p,(n#>p)||CASE WHEN p[1]='frequencies' THEN zeros ELSE blanks END);
 END LOOP;
 n:=n||jsonb_build_object('node_checksum',public.fn_gto_v31_node_checksum(n));
 legacy:=jsonb_set(n,'{line_proof}',((n->'line_proof')-ARRAY['table_start','preflop_line','icm_source_snapshot'])
   ||jsonb_build_object('schema','smarter-poker.pio-line-proof.v1'));
 legacy:=jsonb_set(legacy,'{node_checksum}',to_jsonb(public.fn_gto_v31_node_checksum(legacy)));
 IF public.fn_gto_v31_source_node_valid(legacy) IS NOT TRUE THEN RAISE EXCEPTION 'legacy line rejected'; END IF;
 IF public.fn_gto_v31_source_node_valid(n) IS NOT TRUE THEN RAISE EXCEPTION 'recorded ICM rejected'; END IF;
 PERFORM public.fn_gto_v31_assert_source_contract(n,'smarter-poker.pio-policy.v4',
   n#>>'{complete_public_state,utility,icm_model_bundle_checksum}');
 chip:=jsonb_set(n,'{line_proof,icm_source_snapshot}','null');
 FOR p IN SELECT ARRAY['line_proof','table_start','seats',i::text,'icm_field_index'] FROM generate_series(0,4) i LOOP
   chip:=chip#-p;
 END LOOP;
 chip:=jsonb_set(chip,'{node_context}',(n->'node_context')||
   '{"game_family":"tourney_ev","objective":"chip_ev","utility_context":"chip_ev"}');
 chip:=jsonb_set(chip,'{complete_public_state,utility}',(n#>'{complete_public_state,utility}')||
   '{"icm_model":null,"objective":"chip_ev","utility_context":"chip_ev"}');
 chip:=jsonb_set(chip,'{node_checksum}',to_jsonb(public.fn_gto_v31_node_checksum(chip)));
 IF public.fn_gto_v31_source_node_valid(chip) IS NOT TRUE THEN RAISE EXCEPTION 'recorded chip EV rejected'; END IF;
 -- Remove the 4-chip BBA and increase the open from 9 to 11, preserving a 24-chip pot.
 cash:=jsonb_set(chip,'{node_context}',(chip->'node_context')||
   '{"game_family":"cash","objective":"cash_ev","utility_context":"cash_ev"}');
 cash:=jsonb_set(cash,'{complete_public_state,utility}',(chip#>'{complete_public_state,utility}')||
   '{"objective":"cash_ev","utility_context":"cash_ev"}');
 cash:=jsonb_set(cash,'{line_proof,preflop_line,ante_chips}','0');
 cash:=jsonb_set(cash,'{line_proof,table_start,big_blind_ante_chips}','0');
 cash:=jsonb_set(cash,'{line_proof,preflop_line,open_chips}','11');
 cash:=jsonb_set(cash,'{line_proof,table_start,seats,2,starting_chips}','91');
 cash:=jsonb_set(cash,'{node_checksum}',to_jsonb(public.fn_gto_v31_node_checksum(cash)));
 IF public.fn_gto_v31_source_node_valid(cash) IS NOT TRUE THEN RAISE EXCEPTION 'recorded cash rejected'; END IF;
 FOR candidate IN SELECT unnest(ARRAY[
   jsonb_set(n,'{node_context,table_size}','"invalid"'),
   jsonb_set(n,'{line_proof,chips_per_bb}','"invalid"'),
   jsonb_set(n,'{line_proof,preflop_line,open_chips}','"invalid"')
 ]) LOOP
   invalid:=jsonb_set(candidate,'{node_checksum}',to_jsonb(public.fn_gto_v31_node_checksum(candidate)));
   IF public.fn_gto_v31_recorded_table_valid(invalid) IS DISTINCT FROM false OR
      public.fn_gto_v31_source_node_v4_valid(invalid) IS DISTINCT FROM false THEN
     RAISE EXCEPTION 'malformed numeric declaration accepted';
   END IF;
 END LOOP;
 FOR candidate IN SELECT unnest(ARRAY[
   n#-'{line_proof,table_start}', n#-'{line_proof,table_start,seats,1}',
   n#-'{line_proof,icm_source_snapshot}',
   jsonb_set(n,'{line_proof,preflop_line,opener}','"BB"'),
   jsonb_set(n,'{line_proof,preflop_line,ante_chips}','0'),
   jsonb_set(n,'{line_proof,preflop_line,open_chips}','10'),
   jsonb_set(n,'{line_proof,preflop_line,open_chips}','"9"'),
   jsonb_set(n,'{line_proof,table_start,seats,0,starting_chips}','120'),
   jsonb_set(n,'{line_proof,table_start,seats,0,starting_chips}','101'),
   jsonb_set(n,'{line_proof,table_start,seats,0,icm_field_index}','0'),
   jsonb_set(n,'{line_proof,table_start,seats,0,position}','"CO"'),
   jsonb_set(n,'{line_proof,table_start,seats,0,extra}','true'),
   jsonb_set(n,'{line_proof,icm_source_snapshot,base64}','"e30="'),
   jsonb_set(n,'{complete_public_state,utility,icm_model,payout_per_chip}','1'),
   jsonb_set(n,'{solver_ranges,IP,0}','0'),
   jsonb_set(n,'{line_proof,schema}','"smarter-poker.pio-line-proof.v1"'),
   jsonb_set(chip,'{line_proof,table_start,seats,2,starting_chips}','88'),
   jsonb_set(chip,'{line_proof,icm_source_snapshot}',n#>'{line_proof,icm_source_snapshot}'),
   jsonb_set(cash,'{line_proof,table_start,big_blind_ante_chips}','4'),
   jsonb_set(n-'complete_public_state'-'solver_ranges','{schema}','"smarter-poker.pio-policy.v3"')
 ]) LOOP
   invalid:=jsonb_set(candidate,'{node_checksum}',to_jsonb(public.fn_gto_v31_node_checksum(candidate)));
   IF public.fn_gto_v31_source_node_valid(invalid) IS DISTINCT FROM false THEN
     RAISE EXCEPTION 'invalid recorded line accepted: %',invalid->'line_proof';
   END IF;
 END LOOP;
 IF public.fn_gto_v31_source_node_valid(jsonb_set(chip,'{line_proof,table_start,seats,0,starting_chips}','101'))
   IS DISTINCT FROM false THEN RAISE EXCEPTION 'changed proof accepted with stale digest'; END IF;
 RAISE NOTICE 'V31_RECORDED_SOURCE_V2_OK';
END;
$test$;
