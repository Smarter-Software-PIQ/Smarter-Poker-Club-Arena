import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { VIPMembershipPlate } from '../../src/components/vip/VIPMembershipPlate';

const limits = {
  rabbitHunts: { used: 10, limit: 500 },
  timeBankSeconds: { used: 130, limit: 4000 },
  emojis: { used: 200, limit: 1200 },
  tags: { used: 100, limit: 1000 },
  throwables: { used: 50, limit: 500 },
};

afterEach(cleanup);

describe('VIPMembershipPlate Lifetime contract', () => {
  it('keeps the ordinary VIP monthly Rabbit Hunt and Throwable caps', () => {
    const { container } = render(
      <VIPMembershipPlate status="vip" expiresAt={null} limits={limits} />
    );

    expect(container.textContent).toContain('490 Of 500 Left');
    expect(container.textContent).toContain('450 Of 500 Left');
    expect(container.textContent).toContain('Included Each Month');
    expect(container.textContent).not.toContain('Unlimited With Lifetime VIP');
  });

  it('replaces the Lifetime gameplay meters with unlimited access', () => {
    const { container } = render(
      <VIPMembershipPlate status="lifetime" expiresAt={null} limits={limits} />
    );
    expect(container.textContent).toContain('Lifetime VIP');
    expect(container.textContent).toContain('Never Expires');
    expect(container.querySelector('[role="meter"]')).toBeNull();
    expect(container.textContent).not.toContain('Included Each Month');
  });
});

describe('VIPMembershipPlate time banks', () => {
  it('shows the monthly allowance as 200 time banks, never as seconds', () => {
    const { container } = render(
      <VIPMembershipPlate status="vip" expiresAt={null} limits={limits} />
    );
    const row = [...container.querySelectorAll('.vmp__allowance')].find((li) =>
      li.textContent?.startsWith('Time Banks')
    );
    // 4000 - 130 = 3870 seconds left = 193 whole time banks; the part-used one is not offered.
    expect(row?.textContent).toContain('193 Of 200 Left');
    expect(row?.textContent).not.toMatch(/\d+s\b/);
    expect(row?.querySelector('[role="meter"]')?.getAttribute('aria-valuemax')).toBe('200');
    expect(row?.querySelector('[role="meter"]')?.getAttribute('aria-valuenow')).toBe('7');
  });

  it('falls back to the one client copy when the usage read gave no limit', () => {
    const { container } = render(
      <VIPMembershipPlate
        status="vip"
        expiresAt={null}
        limits={{
          ...limits,
          rabbitHunts: { used: 0, limit: 0 },
          timeBankSeconds: { used: 0, limit: 0 },
        }}
      />
    );
    expect(container.textContent).toContain('500 Of 500 Left');
    expect(container.textContent).toContain('200 Of 200 Left');
  });
});

describe('VIP membership does not advertise a points currency', () => {
  it.each(['none', 'vip', 'lifetime'] as const)(
    'keeps %s membership independent of points',
    (status) => {
      const { container } = render(
        <VIPMembershipPlate status={status} expiresAt={null} limits={limits} />
      );
      expect(container.querySelector('.vmp__points')).toBeNull();
      expect(container.textContent).not.toMatch(/Points|Lifetime Points/);
    }
  );
});
