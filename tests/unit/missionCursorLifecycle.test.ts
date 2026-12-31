import { describe, expect, it } from 'vitest';
import { MissionCursorLifecycle, revisionFate } from '../e2e/support/missionCursorLifecycle';

const topic = 'realtime:daily-mission-revision:owned-fixture';
const join = (ref = '1', t = topic) =>
  JSON.stringify([ref, ref, t, 'phx_join', { access_token: 'never-retained' }]);
const reply = (ref = '1', t = topic, status = 'ok') =>
  JSON.stringify([ref, ref, t, 'phx_reply', { status }]);

describe('Mission cursor certification lifecycle evidence', () => {
  it('keeps a healthy twenty-second interval at zero reads and rejects a timer read', () => {
    let now = 0;
    const observation = new MissionCursorLifecycle(topic, () => now);
    observation.begin();
    now = 20000;
    expect(observation.receipt().reads).toBe(0);
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(1);
  });

  it('accepts the retained 10-to-11 socket scenario only with a correlated mission rejoin', () => {
    const observation = new MissionCursorLifecycle(topic);
    observation.begin();
    observation.clientMessage(11, join());
    observation.serverMessage(11, reply());
    observation.cursorRead();
    expect(observation.receipt()).toMatchObject({ joins: 1, reads: 1, unexplainedReads: 0 });
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(1);
    expect(JSON.stringify(observation.receipt())).not.toContain('never-retained');
    expect(JSON.stringify(observation.receipt())).not.toContain(topic);
  });

  it('never grants credit for unmatched, foreign, failed or duplicate acknowledgments', () => {
    const observation = new MissionCursorLifecycle(topic);
    observation.begin();
    observation.serverMessage(11, reply());
    observation.clientMessage(11, join('2', 'realtime:another-channel'));
    observation.serverMessage(11, reply('2', 'realtime:another-channel'));
    observation.clientMessage(11, join('3'));
    observation.serverMessage(11, reply('3', topic, 'error'));
    observation.clientMessage(11, join('4'));
    observation.serverMessage(12, reply('4'));
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(1);
    observation.serverMessage(11, reply('4'));
    observation.serverMessage(11, reply('4'));
    observation.cursorRead();
    observation.cursorRead();
    expect(observation.receipt()).toMatchObject({ joins: 1, reads: 3, unexplainedReads: 2 });
  });

  it('supports object-shaped Phoenix frames and bounds resume event bursts', () => {
    let now = 0;
    const observation = new MissionCursorLifecycle(topic, () => now);
    observation.begin();
    observation.clientMessage(
      1,
      JSON.stringify({ topic, event: 'phx_join', ref: '9', payload: {} })
    );
    observation.serverMessage(
      1,
      JSON.stringify({ topic, event: 'phx_reply', ref: '9', payload: { status: 'ok' } })
    );
    observation.cursorRead();
    observation.resume('visible');
    observation.resume('focus');
    observation.cursorRead();
    now = 1000;
    observation.resume('focus');
    observation.cursorRead();
    expect(observation.receipt()).toMatchObject({
      joins: 1,
      resumes: 2,
      reads: 3,
      unexplainedReads: 0,
    });
  });

  // Run 52821736199: the completion was broadcast 0.7 seconds before the
  // replacement socket opened, and the page recovered by its cursor read.
  it('sees a dropped link before the client does and until the topic rejoins', () => {
    let now = 0;
    const observation = new MissionCursorLifecycle(topic, () => now);
    observation.clientMessage(10, join('1'));
    observation.serverMessage(10, reply('1'));
    expect(observation.isJoined()).toBe(true);
    now = 5000;
    observation.begin();
    now = 5100;
    observation.socketClosed(10, 1006);
    observation.socketClosed(10, 1006);
    expect(observation.isJoined()).toBe(false);
    observation.clientMessage(11, join('2'));
    expect(observation.isJoined()).toBe(false);
    observation.serverMessage(11, reply('2'));
    expect(observation.isJoined()).toBe(true);
    observation.cursorRead();
    const receipt = observation.receipt();
    expect(receipt).toMatchObject({ losses: 1, joins: 1, reads: 1, unexplainedReads: 0 });
    expect(receipt.timeline[0]).toMatchObject({
      event: 'mission_lost',
      elapsedMs: 100,
      code: 1006,
    });
  });

  it('ends a subscription on leave, error or close, never on an older or foreign one', () => {
    const observation = new MissionCursorLifecycle(topic);
    const ended = (event: string, ref: string, t = topic) =>
      JSON.stringify([ref, ref, t, event, {}]);
    observation.clientMessage(1, join('1'));
    observation.serverMessage(1, reply('1'));
    observation.begin();
    observation.serverMessage(1, ended('phx_close', '1', 'realtime:another-channel'));
    observation.socketClosed(2);
    expect(observation.isJoined()).toBe(true);
    observation.clientMessage(1, ended('phx_leave', '2'));
    observation.clientMessage(1, join('3'));
    observation.serverMessage(1, reply('3'));
    observation.serverMessage(1, ended('phx_close', '1'));
    expect(observation.isJoined()).toBe(true);
    observation.serverMessage(1, ended('phx_error', '3'));
    expect(observation.isJoined()).toBe(false);
    expect(observation.receipt().losses).toBe(2);
  });

  it('explains a missing frame only by a subscription that ended after the send', () => {
    expect(revisionFate(1, 0)).toBe('suppressed');
    expect(revisionFate(2, 1)).toBe('suppressed');
    expect(revisionFate(0, 1)).toBe('interrupted');
    expect(revisionFate(0, 0)).toBe('missing');
  });

  it('credits the read a fresh join owes, once, and nothing older', () => {
    let now = 0;
    const observation = new MissionCursorLifecycle(topic, () => now);
    observation.clientMessage(1, join('1'));
    observation.serverMessage(1, reply('1'));
    now = 50;
    observation.begin();
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(0);
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(1);
    observation.clientMessage(1, join('2'));
    observation.serverMessage(1, reply('2'));
    now = 5000;
    observation.begin();
    observation.cursorRead();
    expect(observation.receipt().unexplainedReads).toBe(1);
  });
});
