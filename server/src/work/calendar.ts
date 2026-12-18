import { Fault } from '../common.ts';

export type Schedule = {
  time: string;
  timeZone: string;
  weekdays: number[]; // ISO weekdays, Monday=1
};
const invalid = () => new Fault('invalid_routine_schedule', 400);

function formatter(timeZone: string) {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      calendar: 'iso8601',
      numberingSystem: 'latn',
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    throw invalid();
  }
}

export function scheduleOf(time: unknown, timeZone: unknown, weekdays: unknown): Schedule {
  if (
    typeof time !== 'string' ||
    !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    typeof timeZone !== 'string' ||
    !/^[a-z][\w+/-]{0,79}$/i.test(timeZone) ||
    !Array.isArray(weekdays) ||
    !weekdays.length ||
    weekdays.length > 7 ||
    weekdays.some((n) => !Number.isInteger(n) || n < 1 || n > 7)
  )
    throw invalid();
  formatter(timeZone);
  return { time, timeZone, weekdays: [...new Set<number>(weekdays)].sort() };
}

const day = 86400000;
const minute = 60000;

// Convert wall fields to a scalar only for calendar arithmetic. Verify
// candidate instants on both sides of a zone transition. Skip a missing
// local minute and run a repeated minute just once at its earlier instant.
export function occurrence(schedule: Schedule, now: number, direction: 1 | -1 = 1) {
  const zone = formatter(schedule.timeZone);
  const wall = (instant: number) => {
    const parts = Object.fromEntries(zone.formatToParts(instant).map((v) => [v.type, Number(v.value)]));
    return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute);
  };
  const target = (Number(schedule.time.slice(0, 2)) * 60 + Number(schedule.time.slice(3))) * minute;
  const date = Math.floor(wall(now) / day) * day;
  for (let step = 0; step <= 14; step++) {
    const candidate = date + step * direction * day + target;
    if (!schedule.weekdays.includes(new Date(candidate).getUTCDay() || 7)) continue;
    const offsets = new Set([-day, 0, day].map((shift) => wall(candidate + shift) - (candidate + shift)));
    const earliest = Math.min(
      ...[...offsets].map((offset) => candidate - offset).filter((at) => wall(at) === candidate),
    );
    if (Number.isFinite(earliest) && (direction === 1 ? earliest > now : earliest <= now)) return earliest;
  }
  throw invalid();
}
