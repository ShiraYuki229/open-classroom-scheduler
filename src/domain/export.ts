import { toCsv } from "./csv";
import type { UnplacedSession } from "./scheduler";
import type { Section, Session } from "./sessions";
import { DAY_LONG_NAMES, formatClock, roomTypeLabel, type Room } from "./setup";
import type { Placement } from "./validate";

export interface ExportData {
  sessions: readonly Session[];
  sections: readonly Section[];
  rooms: readonly Room[];
  placements: readonly Placement[];
  unplaced: readonly UnplacedSession[];
}

export const SECTION_CSV_HEADER = [
  "Section",
  "Day",
  "Start",
  "End",
  "Course code",
  "Course title",
  "Session",
  "Hours",
  "Room",
  "Building",
  "Room type",
  "Room assigned by",
  "Pinned",
] as const;

export const ROOM_CSV_HEADER = [
  "Room",
  "Building",
  "Room type",
  "Day",
  "Start",
  "End",
  "Section",
  "Course code",
  "Course title",
  "Session",
  "Hours",
  "Pinned",
] as const;

export const UNPLACED_CSV_HEADER = [
  "Section",
  "Course code",
  "Course title",
  "Session",
  "Hours",
  "Room type",
  "Reason",
  "Suggested fixes",
] as const;

export function sessionKindLabel(s: Session): string {
  if (s.kind === "lab") return s.meetings > 1 ? `Lab group ${s.meeting} of ${s.meetings}` : "Lab";
  return s.meetings > 1 ? `Lecture ${s.meeting} of ${s.meetings}` : "Lecture";
}

const hours = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

interface Joined {
  s: Session;
  p: Placement;
  room: Room | undefined;
}

function join(data: ExportData): Joined[] {
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  const roomById = new Map(data.rooms.map((r) => [r.id, r]));
  return data.placements.flatMap((p) => {
    const s = byId.get(p.sessionId);
    return s ? [{ s, p, room: p.roomId ? roomById.get(p.roomId) : undefined }] : [];
  });
}

const byTime = (a: Joined, b: Joined) => a.p.day - b.p.day || a.p.start - b.p.start || a.s.code.localeCompare(b.s.code);

export function sectionTimetableRows(data: ExportData, sectionIds?: readonly string[]): string[][] {
  const order = new Map(data.sections.map((s, k) => [s.id, k]));
  const wanted = sectionIds ? new Set(sectionIds) : null;
  return join(data)
    .filter(({ s }) => !wanted || wanted.has(s.sectionId))
    .sort((a, b) => (order.get(a.s.sectionId) ?? 0) - (order.get(b.s.sectionId) ?? 0) || byTime(a, b))
    .map(({ s, p, room }) => [
      s.sectionId,
      DAY_LONG_NAMES[p.day] ?? String(p.day),
      formatClock(p.start),
      formatClock(p.start + s.minutes),
      s.code,
      s.title,
      sessionKindLabel(s),
      hours(s.minutes),
      room?.name ?? "",
      room?.building ?? "",
      s.getsRoom ? roomTypeLabel(s.roomType) : "",
      s.department,
      p.pinned ? "yes" : "",
    ]);
}

export function roomTimetableRows(data: ExportData, roomIds?: readonly string[]): string[][] {
  const order = new Map(data.rooms.map((r, k) => [r.id, k]));
  const wanted = roomIds ? new Set(roomIds) : null;
  return join(data)
    .filter((j): j is Joined & { room: Room } => j.room !== undefined && (!wanted || wanted.has(j.room.id)))
    .sort((a, b) => (order.get(a.room.id) ?? 0) - (order.get(b.room.id) ?? 0) || byTime(a, b))
    .map(({ s, p, room }) => [
      room.name,
      room.building,
      roomTypeLabel(room.type),
      DAY_LONG_NAMES[p.day] ?? String(p.day),
      formatClock(p.start),
      formatClock(p.start + s.minutes),
      s.sectionId,
      s.code,
      s.title,
      sessionKindLabel(s),
      hours(s.minutes),
      p.pinned ? "yes" : "",
    ]);
}

export function unplacedRows(data: ExportData): string[][] {
  const byId = new Map(data.sessions.map((s) => [s.id, s]));
  return data.unplaced.flatMap((u) => {
    const s = byId.get(u.sessionId);
    if (!s) return [];
    return [[
      s.sectionId,
      s.code,
      s.title,
      sessionKindLabel(s),
      hours(s.minutes),
      s.getsRoom ? roomTypeLabel(s.roomType) : `assigned by ${s.department}`,
      u.reason,
      u.fixes.join("; "),
    ]];
  });
}

export const sectionTimetableCsv = (data: ExportData, sectionIds?: readonly string[]) =>
  toCsv([[...SECTION_CSV_HEADER], ...sectionTimetableRows(data, sectionIds)]);

export const roomTimetableCsv = (data: ExportData, roomIds?: readonly string[]) =>
  toCsv([[...ROOM_CSV_HEADER], ...roomTimetableRows(data, roomIds)]);

export const unplacedCsv = (data: ExportData) => toCsv([[...UNPLACED_CSV_HEADER], ...unplacedRows(data)]);

export function fileSafe(name: string): string {
  return name.replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim();
}
