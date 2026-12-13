import type { Session } from "./sessions";
import { DAY_LONG_NAMES, DAY_NAMES, formatClock, roomTypeLabel, type Grid, type Room, type TimeBlock } from "./setup";

export interface Placement {
  sessionId: string;
  day: number;
  start: number;
  roomId: string | null;
  pinned: boolean;
}

export type HardRule =
  | "room-clash"
  | "section-clash"
  | "instructor-clash"
  | "room-type"
  | "room-capacity"
  | "missing-room"
  | "outside-day"
  | "blocked-time"
  | "room-blocked"
  | "same-day-meetings";

export interface Violation {
  rule: HardRule;
  sessionIds: string[];
  message: string;
}

const overlaps = (blocks: readonly TimeBlock[], day: number, start: number, end: number) =>
  blocks.some((b) => b.day === day && start < b.end && end > b.start);

export interface MeetingSpan {
  day: number;
  start: number;
  end: number;
  room: string | number | null;
}

/** Meetings of one lecture may share a day only as one back-to-back run in one room; returns each day's meetings that break this, sorted by start. */
export function sameDayBreaks<T extends MeetingSpan>(meetings: readonly T[]): T[][] {
  const byDay = new Map<number, T[]>();
  for (const m of meetings) byDay.set(m.day, [...(byDay.get(m.day) ?? []), m]);
  const broken: T[][] = [];
  for (const list of byDay.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.start - b.start);
    if (list.some((m, k) => k > 0 && (m.start !== list[k - 1]!.end || m.room !== list[k - 1]!.room))) broken.push(list);
  }
  return broken;
}

export function lectureKey(s: Session): string | null {
  return s.kind === "lecture" ? `${s.sectionId}|${s.entryId}` : null;
}

export const SAME_DAY_RULE = "meetings on the same day must be back to back in the same room";

export function describeSlot(day: number, start: number, end: number): string {
  return `${DAY_NAMES[day] ?? `day ${day}`} ${formatClock(start)}–${formatClock(end)}`;
}

export function validateTimetable(
  sessions: readonly Session[],
  rooms: readonly Room[],
  grid: Grid,
  placements: readonly Placement[],
): Violation[] {
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const violations: Violation[] = [];
  const lectures = new Map<string, (MeetingSpan & { s: Session })[]>();
  const byResource = new Map<string, { p: Placement; s: Session; end: number }[]>();
  const addTo = (key: string, item: { p: Placement; s: Session; end: number }) => {
    const list = byResource.get(key) ?? [];
    list.push(item);
    byResource.set(key, list);
  };

  for (const p of placements) {
    const s = sessionById.get(p.sessionId);
    if (!s) continue;
    const end = p.start + s.minutes;
    const where = `${s.code} (${s.sectionId}) at ${describeSlot(p.day, p.start, end)}`;
    if (!grid.days.includes(p.day) || p.start < grid.start || end > grid.end) {
      violations.push({ rule: "outside-day", sessionIds: [s.id], message: `${where} is outside the teaching day.` });
    }
    if (overlaps(grid.blocked, p.day, p.start, end)) {
      violations.push({ rule: "blocked-time", sessionIds: [s.id], message: `${where} overlaps a blocked time.` });
    }
    if (s.getsRoom) {
      const room = p.roomId ? roomById.get(p.roomId) : undefined;
      if (!room) {
        violations.push({ rule: "missing-room", sessionIds: [s.id], message: `${where} has no room.` });
      } else {
        if (room.type !== s.roomType) {
          violations.push({
            rule: "room-type",
            sessionIds: [s.id],
            message: `${where} is in ${room.name}, which is not a ${roomTypeLabel(s.roomType).toLowerCase()}.`,
          });
        }
        if (room.capacity < s.students) {
          violations.push({
            rule: "room-capacity",
            sessionIds: [s.id],
            message: `${where}: ${room.name} seats ${room.capacity}, fewer than ${s.students} students.`,
          });
        }
        if (overlaps(room.blocked, p.day, p.start, end)) {
          violations.push({ rule: "room-blocked", sessionIds: [s.id], message: `${where}: ${room.name} is blocked then.` });
        }
      }
    }
    const lecture = lectureKey(s);
    if (lecture) lectures.set(lecture, [...(lectures.get(lecture) ?? []), { day: p.day, start: p.start, end, room: p.roomId, s }]);
    const item = { p, s, end };
    for (const a of s.attendees) addTo(`section|${a}|${p.day}`, item);
    if (p.roomId) addTo(`room|${p.roomId}|${p.day}`, item);
    if (s.instructorId) addTo(`instructor|${s.instructorId}|${p.day}`, item);
  }

  const reported = new Set<string>();
  for (const [key, items] of byResource) {
    items.sort((a, b) => a.p.start - b.p.start);
    const kind = key.split("|")[0] as "section" | "room" | "instructor";
    let latest = items[0]!;
    for (let i = 1; i < items.length; i++) {
      const cur = items[i]!;
      const pair = `${kind}|${latest.s.id}|${cur.s.id}`;
      if (cur.p.start < latest.end && !reported.has(pair)) {
        reported.add(pair);
        const rule: HardRule = kind === "section" ? "section-clash" : kind === "room" ? "room-clash" : "instructor-clash";
        const who =
          kind === "section"
            ? cur.s.sectionId
            : kind === "room"
              ? (roomById.get(cur.p.roomId ?? "")?.name ?? cur.p.roomId ?? "a room")
              : `instructor ${cur.s.instructorId}`;
        violations.push({
          rule,
          sessionIds: [latest.s.id, cur.s.id],
          message: `${who} has ${latest.s.code} and ${cur.s.code} at the same time on ${DAY_NAMES[cur.p.day]}.`,
        });
      }
      if (cur.end > latest.end) latest = cur;
    }
  }
  for (const meetings of lectures.values()) {
    for (const run of sameDayBreaks(meetings)) {
      const first = run[0]!;
      violations.push({
        rule: "same-day-meetings",
        sessionIds: run.map((m) => m.s.id),
        message: `${first.s.code} (${first.s.sectionId}) meets at ${run.map((m) => formatClock(m.start)).join(", ")} on ${DAY_LONG_NAMES[first.day]}, but ${SAME_DAY_RULE}.`,
      });
    }
  }
  return violations;
}
