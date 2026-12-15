/**
 * Judge early-buzz tests. Run with: cd server && npm test
 * (node's built-in test runner through tsx; no extra dependencies).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JudgeController } from '../src/shared/buzzer/judgeController.js';
import type { JudgeToAppMessage } from '../src/shared/buzzer/types.js';

/** A fresh judge plus the list of every event it emits. */
function judgeWithLog() {
  const judge = new JudgeController();
  const events: JudgeToAppMessage[] = [];
  judge.onEvent(e => events.push(e));
  /** Events of one type, as [controllerId, reason?] pairs, since the last call to clear(). */
  const outcomes = () => events
    .filter(e => e.type === 'BUZZ_ACCEPTED' || e.type === 'BUZZ_REJECTED' || e.type === 'BUZZ_EARLY')
    .map(e => {
      const p = e.payload as { controllerId: string; reason?: string };
      return `${e.type} ${p.controllerId}${p.reason ? ` ${p.reason}` : ''}`;
    });
  const lastWindowState = () => [...events].reverse().find(e => e.type === 'WINDOW_STATE')?.payload as Record<string, unknown>;
  return { judge, outcomes, lastWindowState, clear: () => { events.length = 0; } };
}

test('everyone window with penalty: an early buzz is BUZZ_EARLY and stays locked out', () => {
  const { judge, outcomes, lastWindowState } = judgeWithLog();
  judge.openWindow({ windowId: 'w', eligibleControllers: [], earlyBuzzPenalty: true });
  judge.receiveBuzz('4');                    // early
  assert.deepEqual(lastWindowState().lockedOutControllers, ['4']);
  assert.equal(lastWindowState().eligibleControllers, undefined, 'everyone window still sends no list');
  judge.armWindow('w');
  judge.receiveBuzz('4');                    // locked out
  judge.receiveBuzz('7');                    // wins
  judge.receiveBuzz('2');                    // too late
  assert.deepEqual(outcomes(), [
    'BUZZ_EARLY 4',
    'BUZZ_REJECTED 4 INELIGIBLE',
    'BUZZ_ACCEPTED 7',
    'BUZZ_REJECTED 2 LOCKED',
  ]);
});

test('listed window: when every listed controller buzzes early, nobody can win (not everyone)', () => {
  const { judge, outcomes, lastWindowState } = judgeWithLog();
  judge.openWindow({ windowId: 's', eligibleControllers: ['3', '4'], earlyBuzzPenalty: true, isSteal: true });
  judge.receiveBuzz('3');
  judge.receiveBuzz('4');
  assert.deepEqual(lastWindowState().eligibleControllers, [], 'an emptied list is sent as [] = nobody left');
  judge.armWindow('s');
  judge.receiveBuzz('1');                    // was never eligible (e.g. the team that already tried)
  judge.receiveBuzz('3');                    // locked out
  assert.deepEqual(outcomes(), [
    'BUZZ_EARLY 3',
    'BUZZ_EARLY 4',
    'BUZZ_REJECTED 1 INELIGIBLE',
    'BUZZ_REJECTED 3 INELIGIBLE',
  ]);
});

test('listed window: one early buzzer out, the others still play (unchanged behaviour)', () => {
  const { judge, outcomes, lastWindowState } = judgeWithLog();
  judge.openWindow({ windowId: 's', eligibleControllers: ['3', '4', '5'], earlyBuzzPenalty: true, isSteal: true });
  judge.receiveBuzz('4');
  assert.deepEqual(lastWindowState().eligibleControllers, ['3', '5']);
  judge.receiveBuzz('4');                    // second early press: already out
  judge.armWindow('s');
  judge.receiveBuzz('9');                    // not listed
  judge.receiveBuzz('5');                    // wins
  assert.deepEqual(outcomes(), [
    'BUZZ_EARLY 4',
    'BUZZ_REJECTED 4 INELIGIBLE',
    'BUZZ_REJECTED 9 INELIGIBLE',
    'BUZZ_ACCEPTED 5',
  ]);
});

test('no penalty: early buzz is NOT_ARMED and the controller can still win (unchanged behaviour)', () => {
  const { judge, outcomes } = judgeWithLog();
  judge.openWindow({ windowId: 'w', eligibleControllers: [], earlyBuzzPenalty: false });
  judge.receiveBuzz('4');
  judge.armWindow('w');
  judge.receiveBuzz('4');
  assert.deepEqual(outcomes(), ['BUZZ_REJECTED 4 NOT_ARMED', 'BUZZ_ACCEPTED 4']);
});

test('a new window clears lock-outs from the previous one', () => {
  const { judge, outcomes, clear } = judgeWithLog();
  judge.openWindow({ windowId: 'a', eligibleControllers: [], earlyBuzzPenalty: true });
  judge.receiveBuzz('4');
  clear();
  judge.openWindow({ windowId: 'b', eligibleControllers: [], earlyBuzzPenalty: true });
  judge.armWindow('b');
  judge.receiveBuzz('4');
  assert.deepEqual(outcomes(), ['BUZZ_ACCEPTED 4']);
});

test('openWindow does not change the caller\'s eligibleControllers array', () => {
  const { judge } = judgeWithLog();
  const list = ['3', '4'];
  judge.openWindow({ windowId: 's', eligibleControllers: list, earlyBuzzPenalty: true });
  judge.receiveBuzz('3');
  assert.deepEqual(list, ['3', '4']);
});
