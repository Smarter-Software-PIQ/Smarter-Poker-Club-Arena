import { expect, it } from 'vitest';
import { memberPromoStory } from './helpers/memberPromoStory';

it('uses a bounded page of distinct current recipients, including repeated grants exactly once', () => {
  const story = memberPromoStory();
  try {
    story.migrate('_promo_status_directory_and_agent_performance.sql');
    story.play(`
      select l_new('batch'||i) from generate_series(1,22) i;
      select l_promo('batch'||i,60) from generate_series(1,22) i;
      select l_promo('batch1',20);
      update club_members set is_active=false where user_id=lu('batch22');
    `);
    function read(after: string) {
      return JSON.parse(
        story.play(`
        set statement_timeout = '8s';
        select d_as('boss'); set lab.role='authenticated';
        set request.headers='{"x-ca-promo-request":"explicit"}';
        select fn_ca_promo_status_directory(cl(),null,${after});
      `)
      );
    }
    const first = read('null');
    expect(first.rows).toHaveLength(20);
    expect(first.next).toBe(first.rows[19].id);
    const second = read(`'${first.next}'::uuid`);
    expect(second.rows).toHaveLength(1);
    expect(second.next).toBeNull();
    const rows = [...first.rows, ...second.rows];
    expect(new Set(rows.map((r) => r.id)).size).toBe(21);
    expect(rows.reduce((sum, r) => sum + r.issued, 0)).toBe(1280);
    const batch1 = story.play("select lu('batch1')");
    expect(rows.find((r) => r.id === batch1)?.issued).toBe(80);
  } finally {
    story.stop();
  }
}, 240000);
