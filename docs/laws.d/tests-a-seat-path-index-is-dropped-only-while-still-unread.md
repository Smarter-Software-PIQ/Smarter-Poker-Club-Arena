# tests/a-seat-path-index-is-dropped-only-while-still-unread.law.test.ts

Guards migration 20261217154016: the two indexes no query read in seventy-four days (idx_tables_live_by_club, ca_club_data_pacific_cash_records_day_idx) are dropped only inside the daily window, in one transaction, after the file itself refuses on any scan, changed definition, constraint or identity backing, or missing fallback index; it drops nothing else and never an index that was read, pinned or kept by 20261212204344.
