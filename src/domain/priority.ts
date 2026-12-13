import type { Curriculum } from "./curriculum";
import type { Session, TermPlan } from "./sessions";
import { formatDuration, openMinutesPerWeek, ROOM_TYPES, roomTypeLabel, slotStarts, type RoomType, type Setup } from "./setup";

export const FACTORS = [
  {
    id: "scarcity",
    label: "Room scarcity",
    help: "How often every room of the needed type is busy, from hours needed ÷ hours open",
    defaultWeight: 10,
  },
  { id: "coupled", label: "Coupled courses", help: "Part of a lecture-lab pair or a co-requisite group", defaultWeight: 7 },
  { id: "longBlock", label: "Long block", help: "Session length compared with the longest session", defaultWeight: 6 },
  { id: "graduating", label: "Graduating year", help: "Year level, with Year 4 highest", defaultWeight: 5 },
  { id: "bottleneck", label: "Bottleneck course", help: "How many later courses depend on this one", defaultWeight: 4 },
  { id: "enrollment", label: "Enrollment", help: "Section size compared with the largest section this term", defaultWeight: 4 },
  { id: "manySections", label: "Many sections", help: "How many sections need the same course this term", defaultWeight: 3 },
] as const;

export type FactorId = (typeof FACTORS)[number]["id"];

export interface Weights {
  factors: Record<FactorId, number>;
  boostEnabled: boolean;
}

export const DEFAULT_WEIGHTS: Weights = {
  factors: Object.fromEntries(FACTORS.map((f) => [f.id, f.defaultWeight])) as Record<FactorId, number>,
  boostEnabled: true,
};

export const BOOST_POINTS_PER_STEP = 5;
export const MAX_BOOST = 5;

export interface RoomTypePressure {
  type: RoomType;
  demandMinutes: number;
  supplyMinutes: number;
  rooms: number;
  booked: number;
  allBusy: number;
  factor: number;
}

export interface ScoredSession {
  session: Session;
  factors: Record<FactorId, number>;
  points: Record<FactorId, number>;
  notes: Record<FactorId, string>;
  boost: number;
  boostPoints: number;
  score: number;
  possibleSlots: number;
  unitLead: boolean;
}

export interface PriorityOrder {
  scored: ScoredSession[];
  units: { unitId: string; score: number; sessionIds: string[] }[];
  pressures: RoomTypePressure[];
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const hours = (minutes: number) => `${+(minutes / 60).toFixed(2)} h`;

export function roomTypePressures(term: TermPlan, setup: Setup): RoomTypePressure[] {
  const demand = new Map<RoomType, number>();
  for (const s of term.sessions) demand.set(s.roomType, (demand.get(s.roomType) ?? 0) + s.minutes);
  const raw = ROOM_TYPES.map(({ id }) => {
    const rooms = setup.rooms.filter((r) => r.type === id);
    const supplyMinutes = rooms.reduce((sum, r) => sum + openMinutesPerWeek(setup.grid, r.blocked), 0);
    const demandMinutes = demand.get(id) ?? 0;
    const booked = supplyMinutes === 0 ? (demandMinutes > 0 ? 1 : 0) : Math.min(1, demandMinutes / supplyMinutes);
    const allBusy = rooms.length === 0 ? (demandMinutes > 0 ? 1 : 0) : booked ** rooms.length;
    return { type: id, demandMinutes, supplyMinutes, rooms: rooms.length, booked, allBusy, factor: 0 };
  });
  const tightest = Math.max(0, ...raw.filter((p) => p.demandMinutes > 0).map((p) => p.allBusy));
  return raw.map((p) => ({ ...p, factor: tightest > 0 && p.demandMinutes > 0 ? p.allBusy / tightest : 0 }));
}

function countPossibleSlots(session: Session, setup: Setup): number {
  const { grid } = setup;
  const rooms = session.getsRoom
    ? setup.rooms.filter((r) => r.type === session.roomType && r.capacity >= session.students)
    : null;
  const overlaps = (blocks: { day: number; start: number; end: number }[], day: number, start: number, end: number) =>
    blocks.some((b) => b.day === day && start < b.end && end > b.start);
  let count = 0;
  for (const day of grid.days) {
    for (const start of slotStarts(grid, session.minutes)) {
      const end = start + session.minutes;
      if (overlaps(grid.blocked, day, start, end)) continue;
      count += rooms ? rooms.filter((r) => !overlaps(r.blocked, day, start, end)).length : 1;
    }
  }
  return count;
}

export function prioritize(
  term: TermPlan,
  curriculum: Curriculum,
  setup: Setup,
  weights: Weights,
  boosts: Readonly<Record<string, number>>,
): PriorityOrder {
  const pressures = roomTypePressures(term, setup);
  const pressureByType = new Map(pressures.map((p) => [p.type, p]));
  const tightest = Math.max(0, ...pressures.filter((p) => p.demandMinutes > 0).map((p) => p.allBusy));
  const longest = Math.max(1, ...term.sessions.map((s) => s.minutes));
  const sectionsByCode = new Map<string, Set<string>>();
  for (const s of term.sessions) {
    const set = sectionsByCode.get(s.code) ?? new Set<string>();
    set.add(s.sectionId);
    sectionsByCode.set(s.code, set);
  }
  const mostSections = Math.max(1, ...[...sectionsByCode.values()].map((s) => s.size));
  const largestSection = Math.max(1, ...term.sessions.map((s) => s.students));
  const factorWeight = (id: FactorId) => Math.max(0, weights.factors[id] ?? DEFAULT_WEIGHTS.factors[id]);
  const weightSum = FACTORS.reduce((sum, f) => sum + factorWeight(f.id), 0);

  const scored: ScoredSession[] = term.sessions.map((session) => {
    const p = pressureByType.get(session.roomType)!;
    const dependents = curriculum.dependentsByCode.get(session.code) ?? 0;
    const sectionCount = sectionsByCode.get(session.code)?.size ?? 1;
    const factors: Record<FactorId, number> = {
      scarcity: p.factor,
      coupled: session.coupledNote ? 1 : 0,
      longBlock: session.minutes / longest,
      graduating: Math.min(1, session.year / 4),
      bottleneck: curriculum.maxDependents > 0 ? dependents / curriculum.maxDependents : 0,
      enrollment: session.students / largestSection,
      manySections: sectionCount / mostSections,
    };
    const notes: Record<FactorId, string> = {
      scarcity:
        p.rooms === 0
          ? `no ${roomTypeLabel(p.type).toLowerCase()} in the room list`
          : `${roomTypeLabel(p.type)}: ${hours(p.demandMinutes)} needed of ${hours(p.supplyMinutes)} open in ${p.rooms} room${p.rooms === 1 ? "" : "s"} (${pct(p.booked)} booked), so all are busy ${pct(p.allBusy)} of the time; tightest type ${pct(tightest)}`,
      coupled: session.coupledNote ?? "not coupled",
      longBlock: `${formatDuration(session.minutes)} of the longest ${formatDuration(longest)}`,
      graduating: `Year ${session.year} of 4`,
      bottleneck: `unlocks ${dependents} later course${dependents === 1 ? "" : "s"} (most: ${curriculum.maxDependents})`,
      enrollment: `${session.students} student${session.students === 1 ? "" : "s"} (largest section: ${largestSection})`,
      manySections: `${sectionCount} section${sectionCount === 1 ? "" : "s"} take ${session.code} this term (most: ${mostSections})`,
    };
    const points = Object.fromEntries(
      FACTORS.map((f) => [f.id, weightSum > 0 ? (100 * factorWeight(f.id) * factors[f.id]) / weightSum : 0]),
    ) as Record<FactorId, number>;
    const boost = Math.max(-MAX_BOOST, Math.min(MAX_BOOST, boosts[session.code] ?? 0));
    const boostPoints = weights.boostEnabled ? boost * BOOST_POINTS_PER_STEP : 0;
    const base = FACTORS.reduce((sum, f) => sum + points[f.id], 0);
    return {
      session,
      factors,
      points,
      notes,
      boost,
      boostPoints,
      score: Math.max(0, Math.min(100, base + boostPoints)),
      possibleSlots: countPossibleSlots(session, setup),
      unitLead: false,
    };
  });

  const compare = (a: ScoredSession, b: ScoredSession) =>
    Math.round(b.score * 1e6) - Math.round(a.score * 1e6) ||
    a.possibleSlots - b.possibleSlots ||
    a.session.code.localeCompare(b.session.code) ||
    a.session.sectionId.localeCompare(b.session.sectionId) ||
    a.session.id.localeCompare(b.session.id);

  const byUnit = new Map<string, ScoredSession[]>();
  for (const s of [...scored].sort(compare)) {
    const list = byUnit.get(s.session.unitId) ?? [];
    list.push(s);
    byUnit.set(s.session.unitId, list);
  }
  const units = [...byUnit.values()].sort((a, b) => compare(a[0]!, b[0]!));
  const ordered: ScoredSession[] = [];
  for (const unit of units) {
    unit.forEach((s, i) => ordered.push({ ...s, unitLead: i === 0 }));
  }
  return {
    scored: ordered,
    units: units.map((u) => ({ unitId: u[0]!.session.unitId, score: u[0]!.score, sessionIds: u.map((s) => s.session.id) })),
    pressures,
  };
}

export function explainScore(s: ScoredSession): string {
  const parts = FACTORS.filter((f) => s.points[f.id] >= 0.5).map((f) => `${f.label.toLowerCase()} ${Math.round(s.points[f.id])}`);
  if (s.boostPoints !== 0) parts.push(`boost ${s.boostPoints > 0 ? "+" : ""}${s.boostPoints}`);
  const raw = FACTORS.reduce((sum, f) => sum + s.points[f.id], 0) + s.boostPoints;
  const capped = raw > 100 ? " (capped at 100)" : raw < 0 ? " (floored at 0)" : "";
  return `${Math.round(s.score)} = ${parts.join(" + ") || "0"}${capped}`;
}
