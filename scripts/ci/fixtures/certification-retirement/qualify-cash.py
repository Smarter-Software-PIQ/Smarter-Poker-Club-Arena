"""Run the exact cash settlement RPC in an isolated database of the disposable PG17 cluster."""


def qualify(source, setup, cases, query):
    migration = source.read_text()
    start = migration.index('CREATE FUNCTION public.fn_ca_retire_cash_fixture(')
    end = migration.index('-- An immutable owner UUID', start)
    owner_end = migration.index('-- Retain all other authority', end)
    owner = source.with_name('20261229101034_retire_never_dealt_river_fixture_owner.sql')
    query("\\connect certification_cash\n" +
          setup.read_text() +
          migration[start:owner_end] + owner.read_text() +
          cases.read_text())
    print('certification-cash-jackpot-retirement-passed')
