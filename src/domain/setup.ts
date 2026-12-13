import { parseCsv, toCsv } from "./csv";
import { BS_PROGRAMS, GRADUATE_PROGRAMS, type AlignmentReport } from "./curriculum";

export const ROOM_TYPES = [
  { id: "lecture", label: "Lecture room" },
  { id: "eng-lab", label: "Engineering lab" },
  { id: "computer-lab", label: "Computer/drafting lab" },
  { id: "physics-lab", label: "Physics lab" },
  { id: "chemistry-lab", label: "Chemistry lab" },
  { id: "electrical-lab", label: "Electrical lab" },
] as const;
export type RoomType = (typeof ROOM_TYPES)[number]["id"];

export function roomTypeLabel(type: RoomType): string {
  return ROOM_TYPES.find((t) => t.id === type)?.label ?? type;
}

export const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const DAY_LONG_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export interface TimeBlock {
  day: number;
  start: number;
  end: number;
}

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  capacity: number;
  building: string;
  blocked: TimeBlock[];
  sample?: boolean;
}

export interface Grid {
  days: number[];
  start: number;
  end: number;
  slotMinutes: number;
  blocked: TimeBlock[];
}

export const DEFAULT_GRID: Grid = { days: [0, 1, 2, 3, 4, 5], start: 7 * 60 + 30, end: 21 * 60, slotMinutes: 90, blocked: [] };

export interface CohortSections {
  count: number;
  enrollment: number | null;
}

export interface Setup {
  term: number;
  academicYear: string;
  versionMapping: Record<string, Record<string, number>>;
  sections: Record<string, Record<string, CohortSections>>;
  sectionSize: number;
  lectureCap: number;
  labCap: number;
  /** Share of the cap a section may go over before another section opens: 0.1 is 10%. */
  overflow: number;
  rooms: Room[];
  roomTypeOverrides: Record<string, RoomType>;
  grid: Grid;
  roomDepartments: string[];
}

export const YEAR_LEVELS = [1, 2, 3, 4] as const;

export function defaultVersion(program: string, year: number): number {
  return (GRADUATE_PROGRAMS as readonly string[]).includes(program) ? 2026 : 2027 - year;
}

function sampleRoom(name: string, type: RoomType, capacity: number, building: string): Room {
  return { id: roomIdFor(name), name, type, capacity, building, blocked: [], sample: true };
}

export const SAMPLE_ROOMS: Room[] = [
  ...[301, 302, 303, 304, 305].map((n) => sampleRoom(`ENG ${n}`, "lecture", 45, "ENG Building")),
  ...[101, 102, 103, 104, 105].map((n) => sampleRoom(`ANX ${n}`, "lecture", 45, "Annex")),
  sampleRoom("ENG Lab 1", "eng-lab", 40, "ENG Building"),
  sampleRoom("ENG Lab 2", "eng-lab", 40, "ENG Building"),
  sampleRoom("ENG Lab 3", "eng-lab", 40, "ENG Building"),
  sampleRoom("Computer Lab 1", "computer-lab", 40, "Annex"),
  sampleRoom("Computer Lab 2", "computer-lab", 40, "Annex"),
  sampleRoom("Physics Lab", "physics-lab", 40, "Science Building"),
  sampleRoom("Chemistry Lab", "chemistry-lab", 40, "Science Building"),
  sampleRoom("Electrical Lab", "electrical-lab", 40, "Electrical Building"),
];

const ALL_PROGRAMS = [...BS_PROGRAMS, ...GRADUATE_PROGRAMS];

export const DEFAULT_SETUP: Setup = {
  term: 1,
  academicYear: "2026–27",
  versionMapping: Object.fromEntries(
    ALL_PROGRAMS.map((p) => [p, Object.fromEntries(YEAR_LEVELS.map((y) => [String(y), defaultVersion(p, y)]))]),
  ),
  sections: Object.fromEntries(
    ALL_PROGRAMS.map((p) => [p, Object.fromEntries(YEAR_LEVELS.map((y) => [String(y), { count: 1, enrollment: null }]))]),
  ),
  sectionSize: 40,
  lectureCap: 30,
  labCap: 24,
  overflow: 0.1,
  rooms: SAMPLE_ROOMS,
  roomTypeOverrides: {},
  grid: DEFAULT_GRID,
  roomDepartments: ["ENG"],
};

export function versionFor(setup: Setup, program: string, year: number): number {
  return setup.versionMapping[program]?.[String(year)] ?? defaultVersion(program, year);
}

export function activeAlignment(report: AlignmentReport, setup: Setup): AlignmentReport {
  const active = (r: { program: string; version: number; year: number }) => r.version === versionFor(setup, r.program, r.year);
  return { moves: report.moves.filter(active), conflicts: report.conflicts.filter(active) };
}

export function sectionPlan(setup: Setup, program: string, year: number): { count: number; students: number } {
  const cohort = setup.sections[program]?.[String(year)] ?? { count: 1, enrollment: null };
  if (cohort.enrollment !== null && cohort.enrollment > 0) {
    const count = sectionsNeeded(cohort.enrollment, setup.lectureCap, setup.overflow);
    return { count, students: Math.ceil(cohort.enrollment / count) };
  }
  return { count: Math.max(0, Math.floor(cohort.count)), students: Math.max(1, setup.sectionSize) };
}

const softCap = (cap: number, overflow: number) => Math.max(1, cap) * (1 + Math.max(0, overflow));

export function sectionsNeeded(enrollment: number, cap: number, overflow: number): number {
  return enrollment <= 0 ? 0 : Math.ceil(enrollment / softCap(cap, overflow) - 1e-9);
}

export function overSoftCap(enrolled: number, maxSlots: number, overflow: number): boolean {
  return maxSlots > 0 && enrolled > softCap(maxSlots, overflow) + 1e-9;
}

export function labGroups(students: number, labCap: number): number {
  return Math.max(1, Math.ceil(students / Math.max(1, labCap)));
}

export interface RoomTypeGuess {
  type: RoomType;
  reason: string;
}

export function guessLabRoomType(course: { code: string; title: string; owners: string[] }): RoomTypeGuess {
  const code = course.code.toUpperCase();
  const title = course.title.toUpperCase();
  const owners = course.owners.map((o) => o.toUpperCase());
  if (owners.includes("PHYSICS") || /^PHYS?\d/.test(code)) {
    return { type: "physics-lab", reason: "PHYSICS course" };
  }
  if (/^CM\d/.test(code) || owners.some((o) => o.includes("CHEM"))) {
    return { type: "chemistry-lab", reason: "chemistry course" };
  }
  const computerWord = /COMPUTER|\bCAD\b|PROGRAMMING|DRAFTING|DRAWING/.exec(title);
  if (/^(CS|CSS|CPE|COE|DSS)\d/.test(code) || /^(CAD|DRAW)/.test(code) || computerWord) {
    return { type: "computer-lab", reason: computerWord ? `title says "${computerWord[0]}"` : "computing course code" };
  }
  if (owners.some((o) => o.startsWith("ELEC")) || /^(EE|ECE)\d/.test(code)) {
    return { type: "electrical-lab", reason: "electrical course" };
  }
  if (owners.includes("ENG") || /^(ENG|MFG|ENR)\d/.test(code)) {
    return { type: "eng-lab", reason: "ENG course" };
  }
  return { type: "lecture", reason: "no lab type matched; uses a general classroom" };
}

export function formatClock(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${h}:${String(m).padStart(2, "0")}`;
}

export function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const FRACTIONS: Record<number, string> = { 0: "", 15: "¼", 30: "½", 45: "¾" };

export function formatHoursInWords(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} minutes`;
  const fraction = FRACTIONS[m];
  if (fraction === undefined) return formatDuration(minutes);
  return `${h}${fraction} hour${h === 1 && m === 0 ? "" : "s"}`;
}

/** Reads "13:30", "9", or "01:30 PM" as minutes after midnight. */
export function parseClock(s: string): number | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([AP]M)?$/i.exec(s.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? 0);
  if (m[3]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0);
  }
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

export function formatBlocks(blocks: readonly TimeBlock[]): string {
  return blocks.map((b) => `${DAY_NAMES[b.day]} ${formatClock(b.start)}-${formatClock(b.end)}`).join("; ");
}

export function parseBlocks(text: string): { blocks: TimeBlock[]; errors: string[] } {
  const blocks: TimeBlock[] = [];
  const errors: string[] = [];
  for (const part of text.split(/[;\n]/)) {
    const p = part.trim();
    if (!p) continue;
    const m = /^([A-Za-z]{3})[a-z]*\s+(\S+)\s*[-–]\s*(\S+)$/.exec(p);
    const day = m ? DAY_NAMES.findIndex((d) => d.toLowerCase() === m[1]!.toLowerCase()) : -1;
    const start = m ? parseClock(m[2]!) : null;
    const end = m ? parseClock(m[3]!) : null;
    if (day < 0 || start === null || end === null || end <= start) {
      errors.push(`"${p}" is not like "Wed 12:00-13:00"`);
      continue;
    }
    blocks.push({ day, start, end });
  }
  return { blocks, errors };
}

export function roomIdFor(name: string): string {
  return `room:${name.trim().toLowerCase().replace(/\s+/g, "-")}`;
}

export const ROOM_CSV_HEADER = ["Name", "Type", "Capacity", "Building", "Blocked times", "Sample"] as const;

export function roomsToCsv(rooms: readonly Room[]): string {
  return toCsv([
    [...ROOM_CSV_HEADER],
    ...rooms.map((r) => [
      r.name,
      roomTypeLabel(r.type),
      r.capacity,
      r.building,
      formatBlocks(r.blocked),
      r.sample ? "yes" : "",
    ]),
  ]);
}

export function roomsFromCsv(text: string): { rooms: Room[]; errors: string[] } {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name.toLowerCase());
  const errors: string[] = [];
  for (const required of ["Name", "Type", "Capacity"]) {
    if (col(required) < 0) errors.push(`Missing the "${required}" column.`);
  }
  if (errors.length > 0) return { rooms: [], errors };
  const rooms: Room[] = [];
  const seen = new Set<string>();
  table.slice(1).forEach((cells, i) => {
    const line = i + 2;
    const cell = (name: string) => (col(name) >= 0 ? (cells[col(name)] ?? "").trim() : "");
    const name = cell("Name");
    if (!name) return;
    const typeText = cell("Type").toLowerCase();
    const type = ROOM_TYPES.find((t) => t.id === typeText || t.label.toLowerCase() === typeText)?.id;
    const capacity = Number.parseInt(cell("Capacity"), 10);
    const { blocks, errors: blockErrors } = parseBlocks(cell("Blocked times"));
    if (!type) errors.push(`Line ${line}: unknown room type "${cell("Type")}".`);
    if (!Number.isFinite(capacity) || capacity <= 0) errors.push(`Line ${line}: capacity must be a positive number.`);
    errors.push(...blockErrors.map((e) => `Line ${line}: ${e}.`));
    const id = roomIdFor(name);
    if (seen.has(id)) errors.push(`Line ${line}: room "${name}" appears twice.`);
    seen.add(id);
    if (type && capacity > 0) {
      const room: Room = { id, name, type, capacity, building: cell("Building"), blocked: blocks };
      if (cell("Sample").toLowerCase() === "yes") room.sample = true;
      rooms.push(room);
    }
  });
  return { rooms, errors };
}

export function gridSlots(grid: Grid): number {
  return Math.max(0, Math.floor((grid.end - grid.start) / grid.slotMinutes));
}

export function slotStarts(grid: Grid, minutes = grid.slotMinutes): number[] {
  const len = Math.ceil(minutes / grid.slotMinutes - 1e-9);
  return Array.from({ length: Math.max(0, gridSlots(grid) - len + 1) }, (_, k) => grid.start + k * grid.slotMinutes);
}

export function dayStartChoices(slotMinutes: number): number[] {
  const out: number[] = [];
  for (let t = DEFAULT_GRID.start; t + slotMinutes <= DEFAULT_GRID.end; t += slotMinutes) out.push(t);
  return out;
}

export function dayEndChoices(start: number, slotMinutes: number): number[] {
  const out: number[] = [];
  for (let t = start + slotMinutes; t <= DEFAULT_GRID.end; t += slotMinutes) out.push(t);
  return out;
}

export function snapDayEnd(start: number, end: number, slotMinutes: number): number {
  const ends = dayEndChoices(start, slotMinutes);
  return ends.filter((t) => t <= end).pop() ?? ends[0]!;
}

export function normalizeGrid(grid: Grid): Grid {
  const starts = dayStartChoices(grid.slotMinutes);
  const start = starts.reduce((best, t) => (Math.abs(t - grid.start) < Math.abs(best - grid.start) ? t : best), starts[0]!);
  return { ...grid, start, end: snapDayEnd(start, grid.end, grid.slotMinutes) };
}

export function periodMarks(grid: Grid): number[] {
  const n = gridSlots(grid);
  return n === 0 ? [] : Array.from({ length: n + 1 }, (_, k) => grid.start + k * grid.slotMinutes);
}

export function periodBlocks(grid: Grid, blocks: readonly TimeBlock[]): TimeBlock[] {
  const out: TimeBlock[] = [];
  for (const day of [...new Set(blocks.map((b) => b.day))].sort((a, b) => a - b)) {
    for (const t of slotStarts(grid)) {
      if (!blocks.some((b) => b.day === day && t < b.end && t + grid.slotMinutes > b.start)) continue;
      const last = out[out.length - 1];
      if (last && last.day === day && last.end === t) last.end = t + grid.slotMinutes;
      else out.push({ day, start: t, end: t + grid.slotMinutes });
    }
  }
  return out;
}

export function openMinutesPerWeek(grid: Grid, extraBlocked: readonly TimeBlock[] = []): number {
  let total = 0;
  for (const day of grid.days) {
    for (const t of slotStarts(grid)) {
      const blocked = [...grid.blocked, ...extraBlocked].some((b) => b.day === day && t < b.end && t + grid.slotMinutes > b.start);
      if (!blocked) total += grid.slotMinutes;
    }
  }
  return total;
}
