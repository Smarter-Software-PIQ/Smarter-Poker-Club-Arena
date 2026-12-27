"""Run the exact cash settlement RPC in an isolated database of the disposable PG17 cluster."""


def qualify(source, setup, cases, query):
    migration = source.read_text()
    start = migration.index('CREATE FUNCTION public.fn_ca_retire_cash_fixture(')
    end = migration.index('-- An immutable owner UUID', start)
    query("\\connect certification_cash\n" +
          setup.read_text() +
          migration[start:end] +
          cases.read_text())
    print('certification-cash-jackpot-retirement-passed')
