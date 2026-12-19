import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { parseZernioEvent, signZernioPayload, verifyZernioSignature } from './zernio';
import { zernioCostUsd } from './zernioBilling';

const secret = 'whsec_' + crypto.randomBytes(32).toString('base64');
const body = JSON.stringify({ id: 'evt_1', type: 'account.connected', data: { object: { accountId: 'a1', profileId: 'p1', platform: 'instagram' } } });
const now = Date.now();
const ts = Math.floor(now / 1000);
const headers = (sig: string, t = ts) => ({ 'webhook-id': 'msg_1', 'webhook-timestamp': String(t), 'webhook-signature': sig });

test('a correctly signed event is accepted', () => {
  assert.equal(verifyZernioSignature(body, headers(signZernioPayload(body, 'msg_1', ts, secret)), secret, now), true);
});
test('a tampered body, wrong secret or old timestamp is refused', () => {
  const sig = signZernioPayload(body, 'msg_1', ts, secret);
  assert.equal(verifyZernioSignature(body + ' ', headers(sig), secret, now), false);
  assert.equal(verifyZernioSignature(body, headers(sig), 'whsec_' + crypto.randomBytes(32).toString('base64'), now), false);
  const old = ts - 400;
  assert.equal(verifyZernioSignature(body, headers(signZernioPayload(body, 'msg_1', old, secret), old), secret, now), false);
  assert.equal(verifyZernioSignature(body, {}, secret, now), false);
});
test('event parsing reads either envelope', () => {
  const v2 = parseZernioEvent(JSON.parse(body));
  assert.equal(v2.workspaceHint.profileId, 'p1');
  assert.equal(v2.account.platform, 'instagram');
  const v1 = parseZernioEvent({ type: 'account.disconnected', profiles: [{ id: 'p2', externalId: 'ws-9' }], account: { accountId: 'a2', platform: 'facebook' } });
  assert.equal(v1.workspaceHint.externalId, 'ws-9');
  assert.equal(v1.account.id, 'a2');
});
test('Zernio cost follows the graduated ladder', () => {
  assert.equal(zernioCostUsd(2), 0);
  assert.equal(zernioCostUsd(10), 48);
  assert.equal(zernioCostUsd(20), 78);
  assert.equal(zernioCostUsd(100), 318);
  assert.equal(zernioCostUsd(1000), 1218);
});

import { covered } from './zernioAddons';
test('a paid extra account counts until its month (plus grace) is over', () => {
  const now = Date.now();
  const day = 86_400_000;
  assert.equal(covered({ status: 'pending', currentPeriodEnd: null }, now), false);
  assert.equal(covered({ status: 'active', currentPeriodEnd: new Date(now + day) }, now), true);
  assert.equal(covered({ status: 'active', currentPeriodEnd: new Date(now - 2 * day) }, now), true); // late renewal, grace
  assert.equal(covered({ status: 'past_due', currentPeriodEnd: new Date(now - 5 * day) }, now), false);
  assert.equal(covered({ status: 'canceled', currentPeriodEnd: new Date(now + day) }, now), true);
  assert.equal(covered({ status: 'canceled', currentPeriodEnd: new Date(now - 1) }, now), false);
});

import { parseZernioDm } from './zernioInbox';
test('a customer DM is read from a message.received event, our own replies and other platforms are not', () => {
  const ev = (over: object = {}) => ({ id: 'e1', event: 'message.received', message: { id: 'm1', conversationId: 'c1', platform: 'instagram', platformMessageId: 'pm1', direction: 'incoming', text: ' hi ', attachments: [], sender: { id: 's1', name: 'Asha' }, ...over }, account: { accountId: 'acc1', profileId: 'p1' } });
  const dm = parseZernioDm(ev())!;
  assert.deepEqual([dm.channel, dm.accountId, dm.conversationId, dm.text, dm.name], ['ig', 'acc1', 'c1', 'hi', 'Asha']);
  assert.equal(parseZernioDm(ev({ platform: 'facebook' }))!.channel, 'fb');
  assert.equal(parseZernioDm(ev({ direction: 'outgoing' })), null);
  assert.equal(parseZernioDm(ev({ platform: 'telegram' })), null);
  assert.equal(parseZernioDm({ ...ev(), event: 'account.connected' }), null);
  assert.equal(parseZernioDm(ev({ text: '', attachments: [{ type: 'image' }] }))!.media, true);
  assert.equal(parseZernioDm(ev({ metadata: { standby: true } }))!.standby, true);
});
