/** When the bot may answer: the reply delay and the working hours a business sets in its dashboard. */
export type ReplyHoursMode = 'always' | 'during' | 'outside';
export const REPLY_HOURS_MODES: ReplyHoursMode[] = ['always', 'during', 'outside'];
export const MAX_REPLY_DELAY_SEC = 3600;

export interface ReplyTiming {
  timezone: string;
  replyDelaySec: number;
  replyHoursMode: string;
  workDays: number[];
  workStart: string;
  workEnd: string;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const validTime = (t: unknown): t is string => typeof t === 'string' && TIME_RE.test(t);
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function localNow(timezone: string, now: Date): { day: number; minute: number } {
  const read = (timeZone: string) => {
    const parts = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).formatToParts(now);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return { day: DAYS.indexOf(get('weekday')), minute: Number(get('hour')) * 60 + Number(get('minute')) };
  };
  try {
    return read(timezone || 'UTC');
  } catch {
    return read('UTC');
  }
}

/** Is it working time for the team? An end at or before the start runs past midnight and belongs to the day it started on. */
export function inWorkingHours(w: ReplyTiming, now = new Date()): boolean {
  if (!validTime(w.workStart) || !validTime(w.workEnd)) return true;
  const { day, minute } = localNow(w.timezone, now);
  const start = minutes(w.workStart);
  const end = minutes(w.workEnd);
  if (start < end) return w.workDays.includes(day) && minute >= start && minute < end;
  return (w.workDays.includes(day) && minute >= start) || (w.workDays.includes((day + 6) % 7) && minute < end);
}

/** May the bot answer customers at this moment? */
export function botOnDuty(w: ReplyTiming, now = new Date()): boolean {
  if (w.replyHoursMode === 'during') return inWorkingHours(w, now);
  if (w.replyHoursMode === 'outside') return !inWorkingHours(w, now);
  return true;
}

export const replyDelayMs = (w: Pick<ReplyTiming, 'replyDelaySec'>) => Math.min(MAX_REPLY_DELAY_SEC, Math.max(0, w.replyDelaySec || 0)) * 1000;
