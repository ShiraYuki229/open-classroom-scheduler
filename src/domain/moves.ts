import type { Session } from "./sessions";
import { DAY_LONG_NAMES, formatClock, roomTypeLabel, type Grid, type Room } from "./setup";
import { lectureKey, SAME_DAY_RULE, validateTimetable, type Placement, type Violation } from "./validate";

export interface MoveTarget {
  day: number;
  start: number;
  /** A room fixed by the view; when undefined the move keeps the current room or picks a free one. */
  roomId?: string | null;
}

export interface MoveCheck {
  ok: boolean;
  placement: Placement;
  problems: string[];
}

export function checkMove(
  sessions: readonly Session[],
  rooms: readonly Room[],
  grid: Grid,
  placements: readonly Placement[],
  sessionId: string,
  target: MoveTarget,
): MoveCheck {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const s = byId.get(sessionId);
  if (!s) throw new Error(`Unknown session ${sessionId}`);
  const current = placements.find((p) => p.sessionId === sessionId);
  const others = placements.filter((p) => p.sessionId !== sessionId);
  const end = target.start + s.minutes;
  const roomBusy = (room: Room) =>
    room.blocked.some((b) => b.day === target.day && target.start < b.end && end > b.start) ||
    others.some((p) => {
      if (p.roomId !== room.id || p.day !== target.day) return false;
      const o = byId.get(p.sessionId);
      return o !== undefined && p.start < end && p.start + o.minutes > target.start;
    });
  const fits = (room: Room) => room.type === s.roomType && room.capacity >= s.students;
  const lecture = lectureKey(s);
  const sibling = (p: Placement) => {
    const o = byId.get(p.sessionId);
    return lecture !== null && o !== undefined && lectureKey(o) === lecture;
  };

  let roomId: string | null = null;
  if (s.getsRoom) {
    if (target.roomId !== undefined) roomId = target.roomId;
    else {
      const sameDay = others.find((p) => p.day === target.day && sibling(p));
      const keep = rooms.find((r) => r.id === (sameDay ?? current)?.roomId);
      if (keep && fits(keep) && !roomBusy(keep)) roomId = keep.id;
      else {
        const alt = rooms
          .filter((r) => fits(r) && !roomBusy(r))
          .sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name))[0];
        roomId = alt?.id ?? keep?.id ?? null;
      }
    }
  }

  const placement: Placement = { sessionId, day: target.day, start: target.start, roomId, pinned: true };
  const roomById = new Map(rooms.map((r) => [r.id, r]));
  const describe = (v: Violation): string => {
    const otherId = v.sessionIds.find((id) => id !== sessionId);
    const other = otherId ? byId.get(otherId) : undefined;
    const room = roomId ? roomById.get(roomId) : undefined;
    switch (v.rule) {
      case "section-clash":
        return `${s.sectionId} already has ${other?.code ?? "another class"} then.`;
      case "room-clash":
        return `${room?.name ?? "The room"} already has ${other?.code ?? "another class"}${other ? ` (${other.sectionId})` : ""} then.`;
      case "instructor-clash":
        return `Its instructor already teaches ${other?.code ?? "another class"} then.`;
      case "outside-day":
        return "That is outside the teaching day.";
      case "blocked-time":
        return "That overlaps a blocked time.";
      case "room-blocked":
        return `${room?.name ?? "The room"} is blocked then.`;
      case "missing-room":
        return `No ${roomTypeLabel(s.roomType).toLowerCase()} is free then.`;
      case "same-day-meetings": {
        const day = DAY_LONG_NAMES[target.day];
        const times = others
          .filter((p) => v.sessionIds.includes(p.sessionId))
          .map((p) => formatClock(p.start))
          .join(" and ");
        return v.sessionIds.includes(sessionId)
          ? `${s.code} already meets on ${day} at ${times}; ${SAME_DAY_RULE}.`
          : `Its other ${s.code} meetings on ${DAY_LONG_NAMES[current!.day]} at ${times} would no longer be back to back; ${SAME_DAY_RULE}.`;
      }
      default:
        return v.message;
    }
  };
  const leftBehind = (v: Violation) =>
    v.rule === "same-day-meetings" &&
    current !== undefined &&
    current.day !== target.day &&
    others.some((p) => v.sessionIds.includes(p.sessionId) && p.day === current.day && sibling(p));
  const problems = validateTimetable(sessions, rooms, grid, [...others, placement])
    .filter((v) => v.sessionIds.includes(sessionId) || leftBehind(v))
    .map(describe);
  return { ok: problems.length === 0, placement, problems: [...new Set(problems)] };
}
