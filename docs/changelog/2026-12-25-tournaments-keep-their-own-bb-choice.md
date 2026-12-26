# 2026-12-25 - tournaments keep their own chips / BB choice (database half)

Dan asked for separate choices for cash and tournaments, with everyone's current choice carried over, and for an "are you sure?" before a click switches the display.

- `user_table_settings.show_stack_in_bb_tournament`: the tournament choice. Copied once from `show_stack_in_bb` for every saved row (989 of 1,323 had BB on), so no table changes on its own.
- `user_table_settings.confirm_bb_switch`: ask first. On by default; "Don't Ask Again" turns it off.
- `show_stack_in_bb` is the cash choice from here on.

The app half ships after this is installed: the settings read names its columns, and naming one that does not exist fails the read for every player.
