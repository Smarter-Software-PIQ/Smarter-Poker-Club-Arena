import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countReads, startWorkCounter, type WorkCounter } from './countedWork.js';

function helper(x: number): number {
  return x + 1;
}
function plain(input: { a: number }): number {
  return helper(input.a);
}
function withLoop(input: { a: number }): number {
  let sum = helper(input.a);
  for (let i = 0; i < 1000; i++) sum += i;
  return sum;
}
function ranBefore(turns: number): number {
  let sum = 0;
  for (let i = 0; i < turns; i++) sum += i;
  return sum;
}

describe('countedWork', () => {
  let counter: WorkCounter;
  beforeAll(() => {
    ranBefore(3); // compiled before counting began
    counter = startWorkCounter();
  });
  afterAll(() => counter.stop());

  it('counts the calls of each function, the same on every run', () => {
    const once = counter.count(() => plain({ a: 1 }));
    expect(once.calls.get('helper countedWork.test.ts')).toBe(1);
    expect(counter.count(() => plain({ a: 1 }))).toEqual(once);
    const twice = counter.count(() => {
      plain({ a: 1 });
      plain({ a: 1 });
    });
    expect(twice.calls.get('helper countedWork.test.ts')).toBe(2);
  });

  it('counts each turn of a loop that calls nothing', () => {
    expect(counter.count(() => withLoop({ a: 1 })).blocks).toBeGreaterThanOrEqual(
      counter.count(() => plain({ a: 1 })).blocks + 1000
    );
  });

  it('refuses a function compiled before counting began: its loop would not be seen', () => {
    expect(() => counter.count(() => ranBefore(1000))).toThrow(/compiled before counting began/);
  });

  it('counts the reads a native call makes on the wrapped input', () => {
    const input = countReads({ a: 1, b: { c: [1, 2, 3] } });
    expect(plain(input.view)).toBe(2);
    expect(input.reads()).toBe(1);
    expect(JSON.stringify(input.view)).toBe('{"a":1,"b":{"c":[1,2,3]}}');
    expect(input.reads()).toBeGreaterThan(8);
  });
});
