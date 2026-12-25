// Keep the owner in the explicit projection so a settings response can be
// attributed to the same signed-in account after a reload.
export const USER_TABLE_SETTINGS_COLUMNS =
  'user_id, highlight_active_players, show_avatars, show_badges, cards_pre_sort, gestures_enabled, card_slide, card_squeeze, show_stack_in_bb, show_stack_in_bb_tournament, confirm_bb_switch, auto_time_bank, enhanced_view, voice_message, text_message, emoji_enabled, blue_buttons_enabled, skip_animations, use_alias, table_alias, multi_auto_switch, multi_action_queue, multi_desktop_alerts, multi_shared_socket, rabbit_hunt_button, auto_rabbit_hunt, all_in_squeeze, settings_touched';
