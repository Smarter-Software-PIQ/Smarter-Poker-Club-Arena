import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MoneyBook } from '../helpers/plantedMoneyErrors';

/** Four wallets that traded 25 chips each way today, and one reading taken since. */
const CLEAN = `
create function moves(text,text,numeric) returns void language sql as $$
  insert into chip_ledger(from_type,from_entity_id,to_type,to_entity_id,amount,category)
  values('player_wallet',u($1),'player_wallet',u($2),$3,'transfer')$$;
create function wallet(text,numeric) returns void language sql as $$
  update club_members set chip_balance=chip_balance+$2 where user_id=u($1)$$;
insert into club_members select u('club'),u(p),1000 from unnest(array['alice','bob','carol','dan']) p;
select moves('alice','bob',25),moves('bob','alice',25),moves('carol','dan',25),moves('dan','carol',25);`;
const CHECK = 'fn_ca_ledger_replay(100)';
const SENT = `select moves('alice','bob',25),wallet('alice',-25),wallet('bob',25);`;

describe('planted errors between the journal and the wallets', () => {
  let book: MoneyBook;
  beforeAll(() => {
    book = MoneyBook.open(CLEAN, ['_the_ledger_replay_reports_every_unexplained_cent.sql']);
    book.play(`select ${CHECK}`);
  }, 90_000);
  afterAll(() => book?.close());

  it('is closed to players', () => {
    expect(book.refusedToPlayers(CHECK)).toContain('permission denied');
  });

  it('says nothing about a transfer that moved both wallets', () => {
    expect(book.read(CHECK, SENT)).toMatchObject({ checked: 4, disagree: 0, worst: 0 });
    expect(book.read(`(select count(*) from raised)`, `${SENT} select ${CHECK}`)).toBe(0);
  });

  it.each<[string, string, number, number]>([
    ['a transfer with no journal row', `select wallet('alice',-25),wallet('bob',25)`, 2, 25],
    ['a transfer journaled twice', `${SENT} select moves('alice','bob',25)`, 2, 25],
    ['a wallet credited twice', `${SENT} select wallet('bob',25)`, 1, 25],
    ['one cent gone', `select wallet('bob',-0.01)`, 1, 0.01],
    ['one cent made', `select wallet('bob',0.01)`, 1, 0.01],
    ['one loss just under the old limit', `select wallet('bob',-99.99)`, 1, 99.99],
    [
      'the right amount in the wrong wallet',
      `select moves('alice','bob',25),wallet('alice',-25),wallet('carol',25)`,
      2,
      25,
    ],
    [
      'a refund journaled and never returned',
      `${SENT} select moves('bob','alice',25),wallet('bob',-25)`,
      1,
      25,
    ],
    ['chips that arrived before their posting', `select wallet('bob',25)`, 1, 25],
  ])('the nightly replay reports %s', (_name, plant, accounts, worst) => {
    const said = book.read<{ disagree: number; worst: number }>(CHECK, plant);
    expect(said.disagree).toBe(accounts);
    expect(Math.abs(said.worst)).toBe(worst);
    expect(book.read(`(select count(*) from raised)`, `${plant}; select ${CHECK}`)).toBe(accounts);
  });
});
