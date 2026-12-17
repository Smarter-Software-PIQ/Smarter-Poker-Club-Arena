/**
 * A shutdown that keeps its distributed leases names the owners that did not
 * stop (2026-12-17, Backup certification of 6c3087643f0d: "GameServer
 * shutdown retained 2 process owner(s)" with the two owners lost to stderr).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeErrorCauses } from './errorReporter.js';

describe('describeErrorCauses', () => {
  it('names every owner the GameServer shutdown retained, with its reason', () => {
    const shutdown = new AggregateError(
      [
        new AggregateError([new Error('worker 2 did not drain in 15000 ms')], 'LiveHorseDecisionWorker did not certify shutdown ownership'),
        new AggregateError([new Error('final batch rpc timed out')], 'HorseExecutionTelemetry did not confirm its final batch'),
      ],
      'GameServer shutdown retained 2 process owner(s); distributed leases were not released'
    );
    expect(describeErrorCauses(shutdown)).toEqual([
      'LiveHorseDecisionWorker did not certify shutdown ownership > worker 2 did not drain in 15000 ms',
      'HorseExecutionTelemetry did not confirm its final batch > final batch rpc timed out',
    ]);
  });

  it('follows cause chains and non-Error reasons, and is bounded', () => {
    const inner = new Error('outer step', { cause: { message: 'pg timeout', code: '57014' } });
    expect(describeErrorCauses(new AggregateError([inner], 'x'))).toEqual(['outer step > pg timeout (57014)']);
    const many = new AggregateError(Array.from({ length: 20 }, (_, i) => new Error(`e${i}`)), 'many');
    expect(describeErrorCauses(many)).toHaveLength(8);
    const long = new AggregateError([new Error('y'.repeat(500))], 'long');
    expect(describeErrorCauses(long)[0]).toHaveLength(240);
  });

  it('a plain error has no causes, and a self-referencing aggregate terminates', () => {
    expect(describeErrorCauses(new Error('plain'))).toEqual([]);
    expect(describeErrorCauses('text')).toEqual([]);
    const loop = new AggregateError([], 'loop');
    (loop as unknown as { errors: unknown[] }).errors = [loop];
    expect(describeErrorCauses(loop)).toEqual([]);
  });

  it('the shutdown_failed lifecycle row carries the causes in its message and detail', () => {
    const src = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    const at = src.indexOf("event: 'shutdown_failed'");
    expect(at).toBeGreaterThan(0);
    const block = src.slice(src.lastIndexOf('function scheduleFailedShutdownExit', at), at + 400);
    expect(block).toContain('const causes = describeErrorCauses(error);');
    expect(block).toContain('| causes: ${causes.join');
    expect(block).toContain('detail: { kind, causes }');
  });
});
