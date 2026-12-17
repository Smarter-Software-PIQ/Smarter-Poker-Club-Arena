/**
 * FROZEN 2026-12-17. `existing` is every group of migration files that share
 * a name (the slug cut at 55 characters) on the day new same-name files were
 * forbidden; no group may be added and none may grow
 * (tests/a-migration-name-is-never-another-files-record.law.test.ts).
 * `honoured` is the subset where the file was never recorded under its own
 * version and production holds the SAME change under the other file's
 * version (re-stamped recordings and SUPERSEDED BY revisions, August to
 * November 2026): for exactly these pairs a name match against the other
 * file's ledger row still reads as recorded
 * (scripts/ci/migration-ledger-match.mjs). Never add a row to let a new
 * migration through: a new file with a taken name is a different migration
 * that would silently never install. Give it its own name.
 *
 * A module, not a JSON file, so every isolated installer harness that copies
 * the applier's import closure carries it without being told.
 */
export const SAME_NAME_MIGRATION_FILES = Object.freeze({
  honoured: [
    {
      file: '20260825090000_seat_the_player_before_claiming_the_seat.sql',
      recordedAs: '20260825084743',
    },
    {
      file: '20260825091500_a_vacated_seat_can_be_sat_in_again.sql',
      recordedAs: '20260825085250',
    },
    {
      file: '20260831160000_the_rake_alarm_learns_the_new_schedule_rows.sql',
      recordedAs: '20260831141737',
    },
    {
      file: '20260831170000_the_rake_alarm_had_blind_spots_between_its_tiers.sql',
      recordedAs: '20260831142001',
    },
    {
      file: '20260831213000_a_gauge_that_times_out_is_not_a_gauge.sql',
      recordedAs: '20260831202451',
    },
    {
      file: '20260831220000_the_gauge_stops_asking_the_unbounded_auditor.sql',
      recordedAs: '20260831204350',
    },
    {
      file: '20260901121500_the_seat_exit_alarm_gets_a_repair_arm.sql',
      recordedAs: '20260901122134',
    },
    {
      file: '20260901201500_one_page_per_finding_not_one_per_row.sql',
      recordedAs: '20260901184724',
    },
    {
      file: '20260903073000_one_definition_each_and_the_snapshot_pages.sql',
      recordedAs: '20260903032151',
    },
    {
      file: '20260903080000_four_rpcs_still_told_a_super_agent_which_players_are_horses.sql',
      recordedAs: '20260903035252',
    },
    {
      file: '20260903090000_the_agent_table_says_what_the_agent_costs.sql',
      recordedAs: '20260903041923',
    },
    {
      file: '20260903100000_a_search_narrows_the_list_not_the_denominator.sql',
      recordedAs: '20260903044023',
    },
    {
      file: '20260903101000_a_row_says_whether_it_opens.sql',
      recordedAs: '20260903045023',
    },
    {
      file: '20260903103000_the_snapshot_carries_the_search_and_the_sort.sql',
      recordedAs: '20260903045109',
    },
    {
      file: '20260909030905_an_alarm_names_the_number_that_actually_failed.sql',
      recordedAs: '20260909031204',
    },
    {
      file: '20260912103000_a_money_trigger_declares_itself.sql',
      recordedAs: '20260912104203',
    },
    {
      file: '20260914011000_rake_rollup_daily_deadline.sql',
      recordedAs: '20260914011009',
    },
    {
      file: '20260914014000_standalone_player_export_rake.sql',
      recordedAs: '20260914013853',
    },
    {
      file: '20260914060300_chip_statement_complete_page_cursor.sql',
      recordedAs: '20260914060325',
    },
    {
      file: '20260914062000_chip_statement_legacy_cursor_refusal.sql',
      recordedAs: '20260914064415',
    },
    {
      file: '20260914070300_chip_statement_cached_boundary_refusal.sql',
      recordedAs: '20260914070338',
    },
    {
      file: '20260914110900_union_integrity_observes_its_own_events.sql',
      recordedAs: '20260914130826',
    },
    {
      file: '20260915134400_cash_move_presence_reads_confirmed_arrivals.sql',
      recordedAs: '20260916044342',
    },
    {
      file: '20260922160729_an_unfinished_finish_is_alerted_per_tournament.sql',
      recordedAs: '20260922162135',
    },
    {
      file: '20261015213440_diamond_hand_history_admits_automatic_arena_membership.sql',
      recordedAs: '20261015213617',
    },
    {
      file: '20261015220231_diamond_launch_copy_and_report_only_rule_are_explicit.sql',
      recordedAs: '20261015220449',
    },
    {
      file: '20261017105645_club_data_counts_what_the_club_played.sql',
      recordedAs: '20261017160125',
    },
    {
      file: '20261024233030_a_refunded_earlier_registration_is_not_a_second_entry.sql',
      recordedAs: '20261024233424',
    },
    {
      file: '20261025030421_a_busted_rebuy_into_another_chair_and_a_never_dealt_add_on_a.sql',
      recordedAs: '20261025082356',
    },
    {
      file: '20261118025205_madness_plo5_vpip_floor_is_forty.sql',
      recordedAs: '20261118030451',
    },
  ],
  existing: {
    a_busted_rebuy_into_another_chair_and_a_never_dealt_add: [
      '20261025030421_a_busted_rebuy_into_another_chair_and_a_never_dealt_add_on_a.sql',
      '20261025082356_a_busted_rebuy_into_another_chair_and_a_never_dealt_add_on_a.sql',
    ],
    a_cloned_table_joins_its_game_as_a_feeder_never_as_a_se: [
      '20260906160550_a_cloned_table_joins_its_game_as_a_feeder_never_as_a_second_.sql',
      '20260906160809_a_cloned_table_joins_its_game_as_a_feeder_never_as_a_second_main_one.sql',
    ],
    a_gauge_that_times_out_is_not_a_gauge: [
      '20260831202451_a_gauge_that_times_out_is_not_a_gauge.sql',
      '20260831213000_a_gauge_that_times_out_is_not_a_gauge.sql',
    ],
    a_money_trigger_declares_itself: [
      '20260912103000_a_money_trigger_declares_itself.sql',
      '20260912104203_a_money_trigger_declares_itself.sql',
    ],
    a_refunded_earlier_registration_is_not_a_second_entry: [
      '20261024233030_a_refunded_earlier_registration_is_not_a_second_entry.sql',
      '20261024233424_a_refunded_earlier_registration_is_not_a_second_entry.sql',
    ],
    a_registrant_the_launch_cannot_seat_is_released_with_an: [
      '20260909235312_a_registrant_the_launch_cannot_seat_is_released_with_an_exac.sql',
      '20260909235426_a_registrant_the_launch_cannot_seat_is_released_with_an_exac.sql',
      '20260909235604_a_registrant_the_launch_cannot_seat_is_released_with_an_exac.sql',
      '20260909235709_a_registrant_the_launch_cannot_seat_is_released_with_an_exac.sql',
    ],
    a_row_says_whether_it_opens: [
      '20260903045023_a_row_says_whether_it_opens.sql',
      '20260903101000_a_row_says_whether_it_opens.sql',
    ],
    a_search_narrows_the_list_not_the_denominator: [
      '20260903044023_a_search_narrows_the_list_not_the_denominator.sql',
      '20260903100000_a_search_narrows_the_list_not_the_denominator.sql',
    ],
    a_vacated_seat_can_be_sat_in_again: [
      '20260825085250_a_vacated_seat_can_be_sat_in_again.sql',
      '20260825091500_a_vacated_seat_can_be_sat_in_again.sql',
    ],
    an_alarm_names_the_number_that_actually_failed: [
      '20260909030905_an_alarm_names_the_number_that_actually_failed.sql',
      '20260909031204_an_alarm_names_the_number_that_actually_failed.sql',
    ],
    an_arena_table_is_governed_by_the_diamond_boundary_not_: [
      '20260911230621_an_arena_table_is_governed_by_the_diamond_boundary_not_a_clu.sql',
      '20260911230657_an_arena_table_is_governed_by_the_diamond_boundary_not_a_cluster.sql',
    ],
    an_unfinished_finish_is_alerted_per_tournament: [
      '20260922160729_an_unfinished_finish_is_alerted_per_tournament.sql',
      '20260922162135_an_unfinished_finish_is_alerted_per_tournament.sql',
    ],
    cash_move_presence_reads_confirmed_arrivals: [
      '20260915134400_cash_move_presence_reads_confirmed_arrivals.sql',
      '20260916044342_cash_move_presence_reads_confirmed_arrivals.sql',
    ],
    chip_statement_cached_boundary_refusal: [
      '20260914070300_chip_statement_cached_boundary_refusal.sql',
      '20260914070338_chip_statement_cached_boundary_refusal.sql',
    ],
    chip_statement_complete_page_cursor: [
      '20260914060300_chip_statement_complete_page_cursor.sql',
      '20260914060325_chip_statement_complete_page_cursor.sql',
    ],
    chip_statement_legacy_cursor_refusal: [
      '20260914062000_chip_statement_legacy_cursor_refusal.sql',
      '20260914064415_chip_statement_legacy_cursor_refusal.sql',
    ],
    club_data_counts_what_the_club_played: [
      '20261017105645_club_data_counts_what_the_club_played.sql',
      '20261017160125_club_data_counts_what_the_club_played.sql',
    ],
    diamond_hand_history_admits_automatic_arena_membership: [
      '20261015213440_diamond_hand_history_admits_automatic_arena_membership.sql',
      '20261015213617_diamond_hand_history_admits_automatic_arena_membership.sql',
    ],
    diamond_launch_copy_and_report_only_rule_are_explicit: [
      '20261015220231_diamond_launch_copy_and_report_only_rule_are_explicit.sql',
      '20261015220449_diamond_launch_copy_and_report_only_rule_are_explicit.sql',
    ],
    four_rpcs_still_told_a_super_agent_which_players_are_ho: [
      '20260903035252_four_rpcs_still_told_a_super_agent_which_players_are_horses.sql',
      '20260903080000_four_rpcs_still_told_a_super_agent_which_players_are_horses.sql',
    ],
    horse_option_register_holdem_tournament_opener_facing_r: [
      '20261214041555_horse_option_register_holdem_tournament_opener_facing_rerais.sql',
      '20261217162721_horse_option_register_holdem_tournament_opener_facing_rerais.sql',
    ],
    madness_plo5_vpip_floor_is_forty: [
      '20261118025205_madness_plo5_vpip_floor_is_forty.sql',
      '20261118030451_madness_plo5_vpip_floor_is_forty.sql',
    ],
    one_definition_each_and_the_snapshot_pages: [
      '20260903032151_one_definition_each_and_the_snapshot_pages.sql',
      '20260903073000_one_definition_each_and_the_snapshot_pages.sql',
    ],
    one_page_per_finding_not_one_per_row: [
      '20260901184724_one_page_per_finding_not_one_per_row.sql',
      '20260901201500_one_page_per_finding_not_one_per_row.sql',
    ],
    push_subscriptions_carry_a_transport_so_a_native_device: [
      '20260908003616_push_subscriptions_carry_a_transport_so_a_native_device_toke.sql',
      '20260908003626_push_subscriptions_carry_a_transport_so_a_native_device_toke.sql',
    ],
    rake_rollup_daily_deadline: [
      '20260914011000_rake_rollup_daily_deadline.sql',
      '20260914011009_rake_rollup_daily_deadline.sql',
    ],
    seat_the_player_before_claiming_the_seat: [
      '20260825084743_seat_the_player_before_claiming_the_seat.sql',
      '20260825090000_seat_the_player_before_claiming_the_seat.sql',
    ],
    standalone_player_export_rake: [
      '20260914013853_standalone_player_export_rake.sql',
      '20260914014000_standalone_player_export_rake.sql',
    ],
    the_agent_table_says_what_the_agent_costs: [
      '20260903041923_the_agent_table_says_what_the_agent_costs.sql',
      '20260903090000_the_agent_table_says_what_the_agent_costs.sql',
    ],
    the_backpay_no_longer_rereads_four_years_to_fix_last_ni: [
      '20260831203955_the_backpay_no_longer_rereads_four_years_to_fix_last_night.sql',
      '20260831204058_the_backpay_no_longer_rereads_four_years_to_fix_last_night_staged.sql',
    ],
    the_buy_in_dialog_reads_the_wallet_the_buy_in_will_char: [
      '20260913170954_the_buy_in_dialog_reads_the_wallet_the_buy_in_will_charge.sql',
      '20260913171116_the_buy_in_dialog_reads_the_wallet_the_buy_in_will_charge_v2.sql',
    ],
    the_gauge_stops_asking_the_unbounded_auditor: [
      '20260831204350_the_gauge_stops_asking_the_unbounded_auditor.sql',
      '20260831220000_the_gauge_stops_asking_the_unbounded_auditor.sql',
    ],
    the_rake_alarm_had_blind_spots_between_its_tiers: [
      '20260831142001_the_rake_alarm_had_blind_spots_between_its_tiers.sql',
      '20260831170000_the_rake_alarm_had_blind_spots_between_its_tiers.sql',
    ],
    the_rake_alarm_learns_the_new_schedule_rows: [
      '20260831141737_the_rake_alarm_learns_the_new_schedule_rows.sql',
      '20260831160000_the_rake_alarm_learns_the_new_schedule_rows.sql',
    ],
    the_seat_exit_alarm_gets_a_repair_arm: [
      '20260901121500_the_seat_exit_alarm_gets_a_repair_arm.sql',
      '20260901122134_the_seat_exit_alarm_gets_a_repair_arm.sql',
    ],
    the_snapshot_carries_the_search_and_the_sort: [
      '20260903045109_the_snapshot_carries_the_search_and_the_sort.sql',
      '20260903103000_the_snapshot_carries_the_search_and_the_sort.sql',
    ],
    union_integrity_observes_its_own_events: [
      '20260914110900_union_integrity_observes_its_own_events.sql',
      '20260914130826_union_integrity_observes_its_own_events.sql',
    ],
  },
});
