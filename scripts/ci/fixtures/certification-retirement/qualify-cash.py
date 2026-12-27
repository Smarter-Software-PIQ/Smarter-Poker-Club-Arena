"""Run the exact cash settlement RPC in an isolated database of the disposable PG17 cluster."""


def qualify(root, fixture, query):
    migration = (root/'supabase/migrations/20261227035400_settle_reserved_cash_runouts.sql').read_text()
    start = migration.index('CREATE FUNCTION public.fn_ca_retire_cash_fixture(')
    end = migration.index('-- An immutable owner UUID', start)
    query("CREATE DATABASE certification_cash;")
    query("\\connect certification_cash\n" +
          (fixture/'cash-fixture.sql').read_text() +
          migration[start:end] +
          (fixture/'cash-test.sql').read_text())
    print('certification-cash-jackpot-retirement-passed')
