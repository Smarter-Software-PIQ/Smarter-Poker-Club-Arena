# tests/the-house-table-is-black.law.test.ts

The poker table is black by default and the player can change it (owner ruling).
The default was written out as `classic_green` in six client files and the
database column, and the only rule beside it asked the copies to agree, so they
agreed on the wrong table. One constant, `DEFAULT_TABLE_SKIN_ID`, now feeds every
default and fallback, and this law compares it with the last default a migration
gave `user_theme_settings.table_id`. Classic Green stays free; saved choices are
never rewritten.
