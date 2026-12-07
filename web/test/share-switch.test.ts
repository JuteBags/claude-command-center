import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shareSwitch, type SharePending, type ShareSwitchEvent } from '../src/ui/share-switch.ts';

const run = (events: ShareSwitchEvent[]) => events.reduce<SharePending>((s, e) => shareSwitch(s, e), '');

test('on, then off, without a reload: the switch is free after "Make public"', () => {
  assert.equal(run(['submit']), 'on');                       // request in flight: switch held
  assert.equal(run(['submit', 'made']), '');                 // made public: usable again (was stuck at 'on')
  assert.equal(run(['submit', 'made', 'revoke']), 'off');    // untick: held while the revoke runs
  assert.equal(run(['submit', 'made', 'revoke', 'revoked']), '');
});

test('a failed share, or Cancel, leaves the switch free', () => {
  assert.equal(run(['submit', 'failed']), '');
  assert.equal(run(['cancel']), '');
  assert.equal(run(['submit', 'made', 'revoke', 'revoked', 'submit', 'made']), '');
});
