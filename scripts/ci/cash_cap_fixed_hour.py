"""One Chicago hour for a whole cash floor proof.

fn_cash_hourly_table_range() answers from the wall clock, so a proof that reads
the cap once, seeds a floor to that cap and then asserts against it compares two
different caps when the run crosses an hour (CI at 23:00 Chicago: 40
tables seeded for 22:00, judged against the 23:00 cap of 29).

pin_cash_cap_hour() changes one thing in the disposable database: the instant the
function uses when its caller names none. The installed body, its schedule and
every other function stay as the migrations wrote them. Call it after the proof
has checked its preimage digests and before it reads the cap.
"""

# A Wednesday: no weekend raise, and the cap the owner set for midday (17 on 20261116153902).
FIXED_INSTANT = '2026-12-02 12:00:00-06'
SIGNATURE = 'public.fn_cash_hourly_table_range(timestamp with time zone)'
WALL_CLOCK = 'p_at timestamp with time zone DEFAULT clock_timestamp()'


def pin_cash_cap_hour(q):
    """`q` runs SQL in the disposable database and returns its text output."""
    installed = q(f"SELECT pg_get_functiondef('{SIGNATURE}'::regprocedure);")
    if installed.count(WALL_CLOCK) != 1:
        raise AssertionError('fn_cash_hourly_table_range no longer defaults to the wall clock; requalify this helper')
    q(installed.replace(WALL_CLOCK, f"p_at timestamp with time zone DEFAULT '{FIXED_INSTANT}'::timestamp with time zone"))
    same = q("SELECT (a.local_hour, a.target_min, a.table_cap) = (b.local_hour, b.target_min, b.table_cap) "
             "FROM public.fn_cash_hourly_table_range() a, "
             f"public.fn_cash_hourly_table_range('{FIXED_INSTANT}'::timestamptz) b;")
    if same != 't':
        raise AssertionError('the cap hour did not hold still')
