import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PromoStory } from './promoStory';

const FIXTURES = resolve(__dirname, '../fixtures/planted-money-errors');
const PRODUCTION: Record<string, string> = JSON.parse(
  readFileSync(join(FIXTURES, 'production-md5.json'), 'utf8')
);

/**
 * PLANTED MONEY ERRORS (2026-12-30). A money check that has never been shown a
 * fault has only been shown to stay quiet. Each book here is a clean synthetic
 * one on a throwaway PostgreSQL, read by production's own check bodies (their
 * md5 is compared with the one production reported). A test plants one fault,
 * reads the check, and rolls the fault back, so every case starts clean.
 */
export class MoneyBook {
  private constructor(private readonly db: PromoStory) {}

  static open(cleanBook: string, migrationSuffixes: string[] = []): MoneyBook {
    const book = new MoneyBook(PromoStory.empty());
    try {
      book.db.play(readFileSync(join(FIXTURES, 'schema.sql'), 'utf8'));
      const bodies = readdirSync(join(FIXTURES, 'functions')).map((file) =>
        readFileSync(join(FIXTURES, 'functions', file), 'utf8')
      );
      book.db.play(`set check_function_bodies=off; ${bodies.join(';\n')};`);
      const installed = JSON.parse(
        book.db.play(`select jsonb_object_agg(proname, md5(pg_get_functiondef(oid)))
          from pg_proc where pronamespace='public'::regnamespace
           and proname = any('{${Object.keys(PRODUCTION).join(',')}}')`)
      );
      for (const [name, md5] of Object.entries(PRODUCTION)) {
        if (installed[name] !== md5) throw new Error(`${name} is not the production body`);
      }
      book.db.play(cleanBook);
      for (const suffix of migrationSuffixes) book.db.migrate(suffix);
      return book;
    } catch (error) {
      book.close();
      throw error;
    }
  }

  /** What the check says once `plant` is in the book. Nothing planted survives the call. */
  read<T = Record<string, unknown>>(check: string, plant = ''): T {
    const out = this.db.play(`begin; ${plant}; select ${check}; rollback;`);
    return JSON.parse(out.split('\n').at(-1) ?? 'null');
  }

  /** The database's own refusal when a signed-in browser calls the check, or null. */
  refusedToPlayers(call: string): string | null {
    return this.db.refusal(`set role authenticated; select ${call}`);
  }

  /** For a fault that needs more than one transaction. */
  play(sql: string): string {
    return this.db.play(sql);
  }

  close() {
    this.db.stop();
  }
}
