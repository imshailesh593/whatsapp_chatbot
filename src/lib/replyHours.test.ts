import test from 'node:test';
import assert from 'node:assert/strict';
import { botOnDuty, inWorkingHours, replyDelayMs, validTime, type ReplyTiming } from './replyHours';

const w = (o: Partial<ReplyTiming> = {}): ReplyTiming => ({ timezone: 'Asia/Kolkata', replyDelaySec: 0, replyHoursMode: 'always', workDays: [1, 2, 3, 4, 5, 6], workStart: '09:00', workEnd: '18:00', ...o });
// 2026-12-16 is a Wednesday, 2026-12-20 a Sunday; India is UTC+5:30
const at = (iso: string) => new Date(iso);

test('working hours follow the business time zone, not the server', () => {
  assert.equal(inWorkingHours(w(), at('2026-12-16T03:29:00Z')), false); // 08:59 in India
  assert.equal(inWorkingHours(w(), at('2026-12-16T03:30:00Z')), true); // 09:00
  assert.equal(inWorkingHours(w(), at('2026-12-16T12:29:00Z')), true); // 17:59
  assert.equal(inWorkingHours(w(), at('2026-12-16T12:30:00Z')), false); // 18:00
});

test('a day that is not a working day is off', () => {
  assert.equal(inWorkingHours(w(), at('2026-12-20T06:00:00Z')), false);
  assert.equal(inWorkingHours(w({ workDays: [0] }), at('2026-12-20T06:00:00Z')), true);
});

test('hours past midnight belong to the day they started on', () => {
  const night = w({ timezone: 'UTC', workStart: '20:00', workEnd: '04:00', workDays: [6] }); // Saturday night
  assert.equal(inWorkingHours(night, at('2026-12-19T21:00:00Z')), true);
  assert.equal(inWorkingHours(night, at('2026-12-20T03:59:00Z')), true); // Sunday early morning
  assert.equal(inWorkingHours(night, at('2026-12-20T21:00:00Z')), false);
  assert.equal(inWorkingHours(night, at('2026-12-19T03:00:00Z')), false); // Friday's night is off
});

test('always, during and outside', () => {
  const open = at('2026-12-16T06:00:00Z');
  const closed = at('2026-12-16T16:00:00Z');
  assert.deepEqual([botOnDuty(w(), open), botOnDuty(w(), closed)], [true, true]);
  assert.deepEqual([botOnDuty(w({ replyHoursMode: 'during' }), open), botOnDuty(w({ replyHoursMode: 'during' }), closed)], [true, false]);
  assert.deepEqual([botOnDuty(w({ replyHoursMode: 'outside' }), open), botOnDuty(w({ replyHoursMode: 'outside' }), closed)], [false, true]);
});

test('bad values never break a reply', () => {
  assert.equal(validTime('24:00'), false);
  assert.equal(validTime('9:00'), false);
  assert.equal(inWorkingHours(w({ timezone: 'Nowhere/Land' }), at('2026-12-16T10:00:00Z')), true);
  assert.equal(replyDelayMs({ replyDelaySec: 99999 }), 3_600_000);
  assert.equal(replyDelayMs({ replyDelaySec: -5 }), 0);
});
