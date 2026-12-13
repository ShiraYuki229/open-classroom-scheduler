import { minCostAssignment } from "./hungarian";
import type { Session } from "./sessions";
import { DAY_LONG_NAMES, formatClock, formatHoursInWords, gridSlots, roomTypeLabel, type Grid, type Room } from "./setup";
import { describeSlot, lectureKey, SAME_DAY_RULE, sameDayBreaks, type Placement } from "./validate";

export type { Placement };

export interface Pin {
  day: number;
  start: number;
  roomId: string | null;
}

export interface UnplacedSession {
  sessionId: string;
  reason: string;
  fixes: string[];
}

export interface ScheduleInput {
  sessions: readonly Session[];
  units: readonly { unitId: string; sessionIds: readonly string[] }[];
  rooms: readonly Room[];
  grid: Grid;
  pins: Readonly<Record<string, Pin>>;
}

export interface ScheduleResult {
  placements: Placement[];
  unplaced: UnplacedSession[];
  swaps: number;
  elapsedMs: number;
}

export const PREFERENCES = {
  maxDayMinutes: 8 * 60,
  maxGapMinutes: 3 * 60,
  longLabPeriods: 4,
} as const;

const PENALTY = {
  overloadPerHour: 10,
  gapPerHour: 10,
  dayLoadPerHour: 0.15,
  sharedCourseOverlap: 3,
  otherBuilding: 2,
  splitRooms: 0.5,
  labFarFromLecture: 6,
  nonStandardMeetingDays: 1,
  consecutiveMeetingDays: 6,
  spareSeat: 0.005,
} as const;

const ROOM_COST_UNIT = Math.round(1 / PENALTY.spareSeat);

const STANDARD_DAY_PAIRS = new Set(["0-3", "1-4", "2-5"]);
const COMBO_BEAM = 40;
const MAX_SWAP_TRIES = 30;
const DAYS = 6;

interface Info {
  s: Session;
  len: number;
  secs: Int32Array[];
  inst: Int32Array | null;
  rooms: number[];
  unit: number;
  siblings: number[];
}

interface Add {
  i: number;
  day: number;
  slot: number;
  room: number;
}

interface Rec extends Add {
  pinned: boolean;
}

interface Cand {
  adds: Add[];
  pen: number;
}

type Group = number[];

export function joinFixes(fixes: readonly string[]): string {
  if (fixes.length === 0) return "";
  const lower = fixes.map((f, k) => (k === 0 ? f : f.charAt(0).toLowerCase() + f.slice(1)));
  if (lower.length === 1) return `${lower[0]}.`;
  return `${lower.slice(0, -1).join(", ")}, or ${lower[lower.length - 1]}.`;
}

function withArticle(label: string): string {
  return /^(a|e|i|o|u)/i.test(label) ? `an ${label}` : `a ${label}`;
}

function roomWord(type: Session["roomType"]): string {
  const label = roomTypeLabel(type);
  return type === "lecture" ? "lecture room" : label.toLowerCase();
}

type RoomPick = "hungarian" | "greedy";

export function schedule(input: ScheduleInput): ScheduleResult {
  return schedulePicked(input, "hungarian");
}

export function scheduleWithGreedyRooms(input: ScheduleInput): ScheduleResult {
  return schedulePicked(input, "greedy");
}

function schedulePicked(input: ScheduleInput, pick: RoomPick): ScheduleResult {
  const t0 = performance.now();
  const { sessions, rooms, grid, pins } = input;
  const slot = grid.slotMinutes;
  const S = gridSlots(grid);
  const days = [...new Set(grid.days)].filter((d) => d >= 0 && d < DAYS).sort((a, b) => a - b);
  const slotOf = (minute: number) => Math.round((minute - grid.start) / slot);

  const gridBlocked = new Uint8Array(DAYS * S);
  const markBlocked = (arr: Uint8Array | Int32Array, blocks: Grid["blocked"], value: number) => {
    for (const b of blocks) {
      if (b.day < 0 || b.day >= DAYS) continue;
      for (let k = 0; k < S; k++) {
        const from = grid.start + k * slot;
        if (from < b.end && from + slot > b.start) arr[b.day * S + k] = value;
      }
    }
  };
  markBlocked(gridBlocked, grid.blocked, 1);
  const roomOcc = rooms.map((r) => {
    const arr = new Int32Array(DAYS * S);
    markBlocked(arr, r.blocked, -1);
    return arr;
  });
  const roomIndex = new Map(rooms.map((r, k) => [r.id, k]));

  const sectionOcc = new Map<string, Int32Array>();
  const instructorOcc = new Map<string, Int32Array>();
  const occFor = (map: Map<string, Int32Array>, key: string) => {
    let arr = map.get(key);
    if (!arr) {
      arr = new Int32Array(DAYS * S);
      map.set(key, arr);
    }
    return arr;
  };

  const indexById = new Map(sessions.map((s, k) => [s.id, k]));
  const unitLists: number[][] = [];
  const unitOf = new Int32Array(sessions.length).fill(-1);
  for (const u of input.units) {
    const members = u.sessionIds.map((id) => indexById.get(id)).filter((k): k is number => k !== undefined && unitOf[k] === -1);
    if (members.length === 0) continue;
    for (const k of members) unitOf[k] = unitLists.length;
    unitLists.push(members);
  }
  const leftovers = new Map<string, number[]>();
  sessions.forEach((s, k) => {
    if (unitOf[k] !== -1) return;
    const list = leftovers.get(s.unitId) ?? [];
    list.push(k);
    leftovers.set(s.unitId, list);
  });
  for (const members of leftovers.values()) {
    for (const k of members) unitOf[k] = unitLists.length;
    unitLists.push(members);
  }

  const lectureGroups = new Map<string, number[]>();
  sessions.forEach((s, k) => {
    const key = lectureKey(s);
    if (key) lectureGroups.set(key, [...(lectureGroups.get(key) ?? []), k]);
  });

  const infos: Info[] = sessions.map((s, k) => ({
    s,
    len: Math.max(1, Math.ceil(s.minutes / slot - 1e-9)),
    secs: s.attendees.map((a) => occFor(sectionOcc, a)),
    inst: s.instructorId ? occFor(instructorOcc, s.instructorId) : null,
    rooms: s.getsRoom
      ? rooms.flatMap((r, ri) => (r.type === s.roomType && r.capacity >= s.students ? [ri] : []))
      : [],
    unit: unitOf[k]!,
    siblings: (lectureGroups.get(lectureKey(s) ?? "") ?? []).filter((o) => o !== k),
  }));
  const unitHasBoth = unitLists.map(
    (m) => m.some((k) => sessions[k]!.kind === "lecture") && m.some((k) => sessions[k]!.kind === "lab"),
  );

  const recs: (Rec | null)[] = [];
  const placedBy = new Int32Array(sessions.length).fill(-1);
  const recsByCode = new Map<string, Set<number>>();
  const buildingCount = new Map<string, Map<string, number>>();
  const dayPenaltyCache = new Map<Int32Array, Float64Array>();
  const unplaced = new Map<number, { reason: string; fixes: string[] }>();
  let swaps = 0;
  let restoring = false;

  const free = (arr: Int32Array, base: number, len: number) => {
    for (let k = 0; k < len; k++) if (arr[base + k] !== 0) return false;
    return true;
  };
  const gridFree = (base: number, len: number) => {
    for (let k = 0; k < len; k++) if (gridBlocked[base + k]) return false;
    return true;
  };
  const sectionFree = (inf: Info, base: number) =>
    gridFree(base, inf.len) && inf.secs.every((sec) => free(sec, base, inf.len)) && (!inf.inst || free(inf.inst, base, inf.len));

  const scratch = new Uint8Array(S);
  let scratchHasLongLab = false;
  const perSlotHour = slot / 60;
  const isLongLab = (inf: Info) => inf.s.kind === "lab" && inf.len >= PREFERENCES.longLabPeriods;

  const scoreScratch = () => {
    let load = 0;
    let gapMinutes = 0;
    let last = -1;
    for (let k = 0; k < S; k++) {
      if (!scratch[k]) continue;
      load++;
      if (last >= 0) gapMinutes += Math.max(0, (k - last - 1) * slot - PREFERENCES.maxGapMinutes);
      last = k;
    }
    const overMinutes = scratchHasLongLab ? 0 : Math.max(0, load * slot - PREFERENCES.maxDayMinutes);
    return (overMinutes / 60) * PENALTY.overloadPerHour + (gapMinutes / 60) * PENALTY.gapPerHour;
  };

  const fillScratch = (sec: Int32Array, day: number) => {
    const base = day * S;
    let load = 0;
    scratchHasLongLab = false;
    for (let k = 0; k < S; k++) {
      const v = sec[base + k]!;
      scratch[k] = v > 0 ? 1 : 0;
      load += scratch[k]!;
      if (v > 0 && isLongLab(infos[recs[v - 1]!.i]!)) scratchHasLongLab = true;
    }
    return load;
  };

  // Per section and day: [existing penalty, existing load in slots]; NaN marks a stale entry.
  const dayBefore = (sec: Int32Array, day: number) => {
    let cache = dayPenaltyCache.get(sec);
    if (!cache) {
      cache = new Float64Array(DAYS * 2).fill(Number.NaN);
      dayPenaltyCache.set(sec, cache);
    }
    if (Number.isNaN(cache[day * 2]!)) {
      cache[day * 2 + 1] = fillScratch(sec, day);
      cache[day * 2] = scoreScratch();
    }
    return cache;
  };

  const dayDelta = (sec: Int32Array, day: number, adds: readonly Add[]) => {
    const before = dayBefore(sec, day);
    fillScratch(sec, day);
    for (const a of adds) {
      if (a.day !== day) continue;
      const inf = infos[a.i]!;
      for (let k = a.slot; k < a.slot + inf.len; k++) scratch[k] = 1;
      if (isLongLab(inf)) scratchHasLongLab = true;
    }
    return (
      scoreScratch() - before[day * 2]! + before[day * 2 + 1]! * perSlotHour * PENALTY.dayLoadPerHour
    );
  };

  const dominantBuilding = (sectionId: string) => {
    const counts = buildingCount.get(sectionId);
    if (!counts) return null;
    let best: string | null = null;
    let n = 0;
    for (const [b, c] of counts) {
      if (c > n || (c === n && best !== null && b < best)) {
        best = b;
        n = c;
      }
    }
    return n > 0 ? best : null;
  };

  const roomPenalty = (inf: Info, r: number) => {
    const room = rooms[r]!;
    let p = (room.capacity - inf.s.students) * PENALTY.spareSeat;
    if (inf.s.kind === "lecture") {
      const home = dominantBuilding(inf.s.sectionId);
      if (home !== null && home !== room.building) p += PENALTY.otherBuilding;
    }
    return p;
  };

  const meetingPenalty = (x: Add, y: Add) => {
    const [a, b] = x.day < y.day ? [x.day, y.day] : [y.day, x.day];
    if (a === b) return 0;
    const split = x.room >= 0 && y.room >= 0 && x.room !== y.room ? PENALTY.splitRooms : 0;
    if (b - a === 1) return PENALTY.consecutiveMeetingDays + split;
    return (STANDARD_DAY_PAIRS.has(`${a}-${b}`) ? 0 : PENALTY.nonStandardMeetingDays) + split;
  };

  const siblingAt = (sib: number, adds: readonly Add[]): Add | null => {
    const proposed = adds.find((x) => x.i === sib);
    if (proposed) return proposed;
    const id = placedBy[sib]!;
    return id >= 0 ? recs[id]! : null;
  };

  const span = (a: Add) => ({ day: a.day, start: a.slot, end: a.slot + infos[a.i]!.len, room: a.room, i: a.i });

  const sameDayClash = (a: Add, adds: readonly Add[]) => {
    const sameDay = [span(a)];
    for (const sib of infos[a.i]!.siblings) {
      const at = siblingAt(sib, adds);
      if (at && at.day === a.day) sameDay.push(span(at));
    }
    return sameDay.length > 1 && sameDayBreaks(sameDay).length > 0 ? sameDay.filter((m) => m.i !== a.i) : null;
  };

  const meetingsFit = (adds: readonly Add[]) => adds.every((a) => sameDayClash(a, adds) === null);

  const sameDayRoom = (inf: Info, day: number) => {
    for (const sib of inf.siblings) {
      const id = placedBy[sib]!;
      if (id >= 0 && recs[id]!.day === day) return recs[id]!.room;
    }
    return null;
  };

  const penaltyFor = (adds: readonly Add[]) => {
    const first = infos[adds[0]!.i]!;
    let p = 0;
    const daysBySec = new Map<Int32Array, number>();
    for (const a of adds) for (const sec of infos[a.i]!.secs) daysBySec.set(sec, (daysBySec.get(sec) ?? 0) | (1 << a.day));
    for (const [sec, mask] of daysBySec) {
      const attending = adds.filter((a) => infos[a.i]!.secs.includes(sec));
      for (const day of days) if (mask & (1 << day)) p += dayDelta(sec, day, attending);
    }
    for (const a of adds) {
      const inf = infos[a.i]!;
      const end = a.slot + inf.len;
      const others = recsByCode.get(inf.s.code);
      if (others) {
        for (const id of others) {
          const r = recs[id]!;
          const o = infos[r.i]!;
          if (o.s.sectionId !== inf.s.sectionId && r.day === a.day && r.slot < end && r.slot + o.len > a.slot) {
            p += PENALTY.sharedCourseOverlap;
          }
        }
      }
      if (a.room >= 0) p += roomPenalty(inf, a.room);
      for (const sib of inf.siblings) {
        const proposed = adds.find((x) => x.i === sib);
        if (proposed) {
          if (sib > a.i) p += meetingPenalty(proposed, a);
          continue;
        }
        const id = placedBy[sib]!;
        if (id >= 0) p += meetingPenalty(recs[id]!, a);
      }
    }
    if (unitHasBoth[first.unit]) {
      let lectureDays = 0;
      const labDays: number[] = [];
      const note = (k: number, day: number) => {
        if (sessions[k]!.kind === "lecture") lectureDays |= 1 << day;
        else labDays.push(day);
      };
      for (const a of adds) note(a.i, a.day);
      for (const k of unitLists[first.unit]!) {
        if (adds.some((x) => x.i === k)) continue;
        const id = placedBy[k]!;
        if (id >= 0) note(k, recs[id]!.day);
      }
      if (lectureDays !== 0) {
        for (const d of labDays) {
          if (!(lectureDays & (1 << d)) && !(d > 0 && lectureDays & (1 << (d - 1)))) p += PENALTY.labFarFromLecture;
        }
      }
    }
    return p;
  };

  const bestRoom = (inf: Info, bases: readonly number[]) => {
    let best = -1;
    let bestPen = Number.POSITIVE_INFINITY;
    for (const r of inf.rooms) {
      if (!bases.every((b) => free(roomOcc[r]!, b, inf.len))) continue;
      const pen = roomPenalty(inf, r);
      if (pen < bestPen) {
        best = r;
        bestPen = pen;
      }
    }
    return best;
  };

  const setRoom = (id: number, room: number) => {
    const r = recs[id];
    if (!r || r.room === room) return;
    const inf = infos[r.i]!;
    const base = r.day * S + r.slot;
    if (r.room >= 0) {
      for (let k = 0; k < inf.len; k++) roomOcc[r.room]![base + k] = 0;
      if (inf.s.kind === "lecture") {
        const counts = buildingCount.get(inf.s.sectionId);
        if (counts) counts.set(rooms[r.room]!.building, (counts.get(rooms[r.room]!.building) ?? 1) - 1);
      }
    }
    r.room = room;
    if (room >= 0) {
      for (let k = 0; k < inf.len; k++) roomOcc[room]![base + k] = id + 1;
      if (inf.s.kind === "lecture") {
        const counts = buildingCount.get(inf.s.sectionId) ?? new Map<string, number>();
        const building = rooms[room]!.building;
        counts.set(building, (counts.get(building) ?? 0) + 1);
        buildingCount.set(inf.s.sectionId, counts);
      }
    }
  };

  const cellsFree = (room: number, base: number, len: number, ignore: ReadonlySet<number>) => {
    const occ = roomOcc[room]!;
    for (let k = 0; k < len; k++) {
      const mark = occ[base + k]!;
      if (mark === 0) continue;
      if (mark > 0 && ignore.has(mark - 1)) continue;
      return false;
    }
    return true;
  };

  const starterRecs = (day: number, slot: number) => {
    const out: number[] = [];
    for (let id = 0; id < recs.length; id++) {
      const r = recs[id];
      if (r && r.day === day && r.slot === slot && infos[r.i]!.s.getsRoom) out.push(id);
    }
    return out;
  };

  const lockedRoom = (i: number, day: number): number | null => {
    const pin = pins[sessions[i]!.id];
    if (pin && pin.roomId !== null) {
      const room = roomIndex.get(pin.roomId);
      if (room !== undefined) return room;
    }
    const same = sameDayRoom(infos[i]!, day);
    return same !== null && same >= 0 ? same : null;
  };

  const solvePeriod = (day: number, slot: number, extra: number | null): Map<number, number> | null => {
    const base = day * S + slot;
    const starters = starterRecs(day, slot).map((id) => ({ i: recs[id]!.i, recId: id }));
    if (extra !== null && !starters.some((s) => s.i === extra)) starters.push({ i: extra, recId: -1 });
    if (starters.length === 0) return new Map();

    const ignore = new Set<number>();
    for (const s of starters) if (s.recId >= 0) ignore.add(s.recId);

    const fixed = new Map<number, number>();
    const movable: { i: number; recId: number }[] = [];
    for (const s of starters) {
      const lock = lockedRoom(s.i, day);
      if (lock === null) movable.push(s);
      else fixed.set(s.i, lock);
    }

    const taken = new Set<number>();
    for (const [i, room] of fixed) {
      const inf = infos[i]!;
      if (taken.has(room) || !inf.rooms.includes(room) || !cellsFree(room, base, inf.len, ignore)) return null;
      taken.add(room);
    }

    movable.sort((a, b) => (sessions[a.i]!.id < sessions[b.i]!.id ? -1 : sessions[a.i]!.id > sessions[b.i]!.id ? 1 : 0));
    const columns: number[] = [];
    const seen = new Set<number>();
    for (const s of movable) {
      for (const room of infos[s.i]!.rooms) {
        if (taken.has(room) || seen.has(room)) continue;
        if (!cellsFree(room, base, infos[s.i]!.len, ignore)) continue;
        seen.add(room);
        columns.push(room);
      }
    }
    columns.sort((a, b) => (rooms[a]!.id < rooms[b]!.id ? -1 : rooms[a]!.id > rooms[b]!.id ? 1 : 0));

    const plan = new Map<number, number>(fixed);
    if (movable.length === 0) return plan;
    // A one-seat change outranks every decision to keep a room a session already has.
    const stayScale = movable.length + 1;
    const matrix = movable.map((s) => {
      const inf = infos[s.i]!;
      const held = s.recId >= 0 ? recs[s.recId]!.room : -1;
      return columns.map((room) => {
        if (!inf.rooms.includes(room) || !cellsFree(room, base, inf.len, ignore)) return Number.POSITIVE_INFINITY;
        const stay = room === held ? 0 : 1;
        return Math.round(roomPenalty(inf, room) * ROOM_COST_UNIT) * stayScale + stay;
      });
    });
    const match = minCostAssignment(matrix);
    if (!match) return null;
    movable.forEach((s, row) => plan.set(s.i, columns[match.assignment[row]!]!));
    return plan;
  };

  const applyPlan = (day: number, slot: number, plan: Map<number, number>) => {
    const ids = starterRecs(day, slot);
    const next: number[] = [];
    for (const id of ids) {
      const room = plan.get(recs[id]!.i);
      if (room === undefined || room < 0) return false;
      next.push(room);
    }
    for (const id of ids) setRoom(id, -1);
    ids.forEach((id, k) => setRoom(id, next[k]!));
    return true;
  };

  const snapRooms = () => ({
    occ: roomOcc.map((arr) => arr.slice()),
    rooms: recs.map((r) => (r ? r.room : -2)),
    buildings: new Map([...buildingCount].map(([section, counts]) => [section, new Map(counts)])),
  });

  const restoreRooms = (snap: ReturnType<typeof snapRooms>) => {
    snap.occ.forEach((arr, i) => roomOcc[i]!.set(arr));
    for (let i = 0; i < snap.rooms.length; i++) {
      const r = recs[i];
      if (r && snap.rooms[i] !== -2) r.room = snap.rooms[i]!;
    }
    buildingCount.clear();
    for (const [section, counts] of snap.buildings) buildingCount.set(section, new Map(counts));
  };

  const candsFor = (g: Group): Cand[] => {
    const i = g[0]!;
    const inf = infos[i]!;
    const out: Cand[] = [];
    for (const day of days) {
      const fixedRoom = sameDayRoom(inf, day);
      for (let st = 0; st + inf.len <= S; st++) {
        const base = day * S + st;
        if (!sectionFree(inf, base)) continue;
        let room = -1;
        if (inf.s.getsRoom) {
          if (pick === "greedy") {
            room = fixedRoom ?? bestRoom(inf, [base]);
            if (room < 0 || !free(roomOcc[room]!, base, inf.len)) continue;
          } else {
            const plan = solvePeriod(day, st, i);
            const assigned = plan?.get(i);
            if (assigned === undefined) continue;
            room = assigned;
          }
        }
        const adds = [{ i, day, slot: st, room }];
        if (!meetingsFit(adds)) continue;
        out.push({ adds, pen: penaltyFor(adds) });
      }
    }
    return out;
  };

  const commitTime = (a: Add, pinned: boolean) => {
    const id = recs.length;
    recs.push({ ...a, room: -1, pinned });
    const inf = infos[a.i]!;
    const base = a.day * S + a.slot;
    for (let k = 0; k < inf.len; k++) {
      for (const sec of inf.secs) sec[base + k] = id + 1;
      if (inf.inst) inf.inst[base + k] = id + 1;
    }
    placedBy[a.i] = id;
    for (const sec of inf.secs) dayPenaltyCache.get(sec)?.fill(Number.NaN);
    const codeSet = recsByCode.get(inf.s.code) ?? new Set<number>();
    codeSet.add(id);
    recsByCode.set(inf.s.code, codeSet);
    return id;
  };

  const commit = (a: Add, pinned: boolean) => {
    const id = commitTime(a, pinned);
    setRoom(id, a.room);
    return id;
  };

  const reassignAround = (day: number, slot: number, len: number) => {
    const slots = new Set<number>([slot]);
    for (const o of recs) {
      if (!o || o.day !== day || !infos[o.i]!.s.getsRoom) continue;
      if (o.slot < slot + len && slot < o.slot + infos[o.i]!.len) slots.add(o.slot);
    }
    for (const st of slots) {
      const plan = solvePeriod(day, st, null);
      if (plan) applyPlan(day, st, plan);
    }
  };

  const uncommit = (id: number) => {
    const r = recs[id];
    if (!r) return;
    const inf = infos[r.i]!;
    const base = r.day * S + r.slot;
    for (let k = 0; k < inf.len; k++) {
      for (const sec of inf.secs) sec[base + k] = 0;
      if (inf.inst) inf.inst[base + k] = 0;
    }
    const day = r.day;
    const slot = r.slot;
    const len = inf.len;
    const getsRoom = inf.s.getsRoom;
    setRoom(id, -1);
    placedBy[r.i] = -1;
    recs[id] = null;
    for (const sec of inf.secs) dayPenaltyCache.get(sec)?.fill(Number.NaN);
    recsByCode.get(inf.s.code)?.delete(id);
    if (pick === "hungarian" && getsRoom && !restoring) reassignAround(day, slot, len);
  };

  const commitHungarian = (adds: readonly Add[], pinned: boolean): boolean => {
    const snap = snapRooms();
    const ids: number[] = [];
    const undo = () => {
      restoring = true;
      for (let k = ids.length - 1; k >= 0; k--) uncommit(ids[k]!);
      restoring = false;
      restoreRooms(snap);
      return false;
    };
    for (const a of adds) ids.push(commitTime(a, pinned));
    for (const a of adds) {
      const inf = infos[a.i]!;
      if (!inf.s.getsRoom) continue;
      const id = placedBy[a.i]!;
      const base = a.day * S + a.slot;
      const lock = lockedRoom(a.i, a.day);
      const chosen = lock ?? a.room;
      if (chosen >= 0 && free(roomOcc[chosen]!, base, inf.len)) setRoom(id, chosen);
    }
    const periods: number[] = [];
    for (const a of adds) {
      if (!infos[a.i]!.s.getsRoom) continue;
      const key = a.day * S + a.slot;
      if (!periods.includes(key)) periods.push(key);
    }
    for (const key of periods) {
      const day = Math.floor(key / S);
      const slot = key - day * S;
      const plan = solvePeriod(day, slot, null);
      if (!plan || !applyPlan(day, slot, plan)) return undo();
    }
    return true;
  };

  const commitAdds = (adds: readonly Add[], pinned: boolean) => {
    if (pick === "greedy") {
      for (const a of adds) commit(a, pinned);
      return true;
    }
    return commitHungarian(adds, pinned);
  };

  const overlapsAdds = (a: readonly Add[], b: readonly Add[]) =>
    a.some((x) =>
      b.some((y) => x.day === y.day && x.slot < y.slot + infos[y.i]!.len && y.slot < x.slot + infos[x.i]!.len),
    );

  const placeGroups = (groups: readonly Group[]): boolean => {
    if (groups.length === 1) {
      const cands = candsFor(groups[0]!);
      let best: Cand | null = null;
      for (const c of cands) if (!best || c.pen < best.pen) best = c;
      if (!best) return false;
      return commitAdds(best.adds, false);
    }
    if (groups.length === 2) {
      const A = candsFor(groups[0]!).sort((x, y) => x.pen - y.pen);
      const B = candsFor(groups[1]!).sort((x, y) => x.pen - y.pen);
      if (A.length === 0 || B.length === 0) return false;
      let best: Add[] | null = null;
      let bestPen = Number.POSITIVE_INFINITY;
      for (const a of A.slice(0, COMBO_BEAM)) {
        for (const b of B.slice(0, COMBO_BEAM)) {
          if (overlapsAdds(a.adds, b.adds)) continue;
          const adds = [...a.adds, ...b.adds];
          if (!meetingsFit(adds)) continue;
          const pen = penaltyFor(adds);
          if (pen < bestPen) {
            best = adds;
            bestPen = pen;
          }
        }
      }
      if (!best) {
        for (const a of A) {
          for (const b of B) {
            if (a.pen + b.pen >= bestPen || overlapsAdds(a.adds, b.adds) || !meetingsFit([...a.adds, ...b.adds])) continue;
            best = [...a.adds, ...b.adds];
            bestPen = a.pen + b.pen;
          }
        }
      }
      if (!best) return false;
      return commitAdds(best, false);
    }
    const done: number[] = [];
    for (const g of groups) {
      if (!placeGroups([g])) {
        for (let k = done.length - 1; k >= 0; k--) uncommit(done[k]!);
        return false;
      }
      for (const k of g) done.push(placedBy[k]!);
    }
    return true;
  };

  const groupsOf = (members: readonly number[]): Group[] => members.map((k) => [k]);

  const blockersIn = (arr: Int32Array, base: number, len: number, into: number[]) => {
    for (let k = 0; k < len; k++) {
      const v = arr[base + k]!;
      if (v === 0) continue;
      if (v < 0) return false;
      const r = recs[v - 1]!;
      if (r.pinned) return false;
      const u = infos[r.i]!.unit;
      if (!into.includes(u)) into.push(u);
      if (into.length > 1) return false;
    }
    return true;
  };

  const relaxedCands = (g: Group): { adds: Add[]; blocker: number; pen: number }[] => {
    const inf = infos[g[0]!]!;
    const out: { adds: Add[]; blocker: number; pen: number }[] = [];
    for (const day of days) {
      for (let st = 0; st + inf.len <= S; st++) {
        const bases = [day * S + st];
        const sectionBlockers: number[] = [];
        if (!bases.every((b) => gridFree(b, inf.len) && inf.secs.every((sec) => blockersIn(sec, b, inf.len, sectionBlockers)))) continue;
        if (inf.inst && !bases.every((b) => blockersIn(inf.inst!, b, inf.len, sectionBlockers))) continue;
        const roomChoices = inf.s.getsRoom ? inf.rooms : [-1];
        for (const r of roomChoices) {
          const blockers = [...sectionBlockers];
          if (r >= 0 && !bases.every((b) => blockersIn(roomOcc[r]!, b, inf.len, blockers))) continue;
          if (blockers.length !== 1 || blockers[0] === inf.unit) continue;
          const adds = [{ i: g[0]!, day, slot: st, room: r }];
          if (!meetingsFit(adds)) continue;
          out.push({ adds, blocker: blockers[0]!, pen: penaltyFor(adds) });
        }
      }
    }
    return out.sort((a, b) => a.pen - b.pen);
  };

  const trySwap = (g: Group): boolean => {
    const tried = new Set<string>();
    let attempts = 0;
    for (const c of relaxedCands(g)) {
      if (attempts >= MAX_SWAP_TRIES) break;
      const key = `${c.blocker}|${c.adds.map((a) => `${a.day}.${a.slot}.${a.room}`).join(",")}`;
      if (tried.has(key)) continue;
      tried.add(key);
      attempts++;
      const moved = unitLists[c.blocker]!.filter((k) => placedBy[k]! >= 0 && !recs[placedBy[k]!]!.pinned);
      const saved = moved.map((k) => {
        const r = recs[placedBy[k]!]!;
        return { i: r.i, day: r.day, slot: r.slot, room: r.room };
      });
      restoring = true;
      for (const k of moved) uncommit(placedBy[k]!);
      restoring = false;
      const afterRemoval = snapRooms();
      const ok = c.adds.every((a) => {
        const inf = infos[a.i]!;
        const base = a.day * S + a.slot;
        return sectionFree(inf, base) && (a.room < 0 || free(roomOcc[a.room]!, base, inf.len));
      });
      if (ok && commitAdds(c.adds, false)) {
        if (placeGroups(groupsOf(moved))) return true;
        restoring = true;
        for (const k of moved) if (placedBy[k]! >= 0) uncommit(placedBy[k]!);
        for (const a of c.adds) if (placedBy[a.i]! >= 0) uncommit(placedBy[a.i]!);
        restoring = false;
      }
      restoreRooms(afterRemoval);
      for (const r of saved) commit(r, false);
    }
    return false;
  };

  const diagnose = (g: Group): { reason: string; fixes: string[] } => {
    const inf = infos[g[0]!]!;
    const s = inf.s;
    const dur = formatHoursInWords(s.minutes);
    const sec = s.sectionId;
    const word = roomWord(s.roomType);
    if (days.length === 0) return { reason: "No teaching days are selected.", fixes: ["Choose teaching days on the Setup screen"] };
    if (inf.len > S) {
      return {
        reason: `This ${dur} block is longer than the teaching day (${formatClock(grid.start)}–${formatClock(grid.end)}).`,
        fixes: ["Lengthen the teaching day on the Setup screen"],
      };
    }
    if (s.getsRoom) {
      const ofType = rooms.filter((r) => r.type === s.roomType);
      if (ofType.length === 0) {
        return {
          reason: `There is no ${word} in the room list, so ${s.code} for ${sec} has nowhere to go.`,
          fixes: [`Add ${withArticle(word)} on the Setup screen`, `Change the room type for ${s.code}`, `Stop assigning rooms for ${s.department} courses`],
        };
      }
      if (inf.rooms.length === 0) {
        const largest = Math.max(...ofType.map((r) => r.capacity));
        return {
          reason: `The largest ${word} seats ${largest}, but ${sec} has ${s.students} students.`,
          fixes: [`Add a larger ${word}`, "Split the cohort into more sections"],
        };
      }
    }
    let sectionWindows = 0;
    let roomWindows = 0;
    const ruleDays = new Set<number>();
    let fitWindows = 0;
    for (const day of days) {
      for (let st = 0; st + inf.len <= S; st++) {
        const bases = [day * S + st];
        const sectionOpen = bases.every((b) => sectionFree(inf, b));
        if (sectionOpen) sectionWindows++;
        const openRooms = s.getsRoom && bases.every((b) => gridFree(b, inf.len)) ? inf.rooms.filter((r) => bases.every((b) => free(roomOcc[r]!, b, inf.len))) : [];
        if (openRooms.length > 0) roomWindows++;
        for (const room of sectionOpen ? (s.getsRoom ? openRooms : [-1]) : []) {
          if (sameDayClash({ i: g[0]!, day, slot: st, room }, [])) ruleDays.add(day);
          else fitWindows++;
        }
      }
    }
    const others = s.kind === "lab" ? "labs" : "classes";
    if (ruleDays.size > 0 && fitWindows === 0) {
      const dayList = [...ruleDays].map((d) => DAY_LONG_NAMES[d]).join(" and ");
      return {
        reason: `${s.code} for ${sec} already meets on ${dayList}, and its other free times there are not right next to that meeting in the same room. Two meetings of one lecture can share a day only back to back in the same room.`,
        fixes: ["Add another teaching day", "Free the period next to its other meeting", `Lower the priority of ${sec}'s other ${others}`],
      };
    }
    if (sectionWindows === 0) {
      return {
        reason: `${sec} has no ${dur} free in a row on any day.`,
        fixes: ["Add an evening slot or another teaching day", `Lower the priority of ${sec}'s other ${others}`],
      };
    }
    if (s.getsRoom && roomWindows === 0) {
      return {
        reason: `No ${word} has ${dur} free in a row.`,
        fixes: [`Add ${withArticle(s.kind === "lab" ? "lab" : word)}`, "Add an evening slot", `Lower the priority of other ${word} sessions`],
      };
    }
    if (s.getsRoom) {
      return {
        reason: `No ${word} is free for ${dur} at a time when ${sec} is free.`,
        fixes: [`Add ${withArticle(s.kind === "lab" ? "lab" : word)}`, "Add an evening slot", `Lower the priority of ${sec}'s other ${others}`],
      };
    }
    return {
      reason: `No ${dur} window is free for both ${sec} and its instructor.`,
      fixes: ["Add an evening slot", `Lower the priority of ${sec}'s other ${others}`],
    };
  };

  const pinProblem = (k: number, pin: Pin): { add: Add | null; problem: string | null } => {
    const inf = infos[k]!;
    const s = inf.s;
    const st = slotOf(pin.start);
    if (!days.includes(pin.day)) return { add: null, problem: "that day is not a teaching day" };
    if ((pin.start - grid.start) % slot !== 0) return { add: null, problem: "that time is not at the start of a period" };
    if (st < 0 || st + inf.len > S) return { add: null, problem: "that is outside the teaching day" };
    const base = pin.day * S + st;
    if (!gridFree(base, inf.len)) return { add: null, problem: "that time is blocked" };
    const clashWith = (arr: Int32Array) => {
      for (let n = 0; n < inf.len; n++) {
        const v = arr[base + n]!;
        if (v > 0) return infos[recs[v - 1]!.i]!.s.code;
      }
      return null;
    };
    const sectionClash = inf.secs.map(clashWith).find((c) => c !== null) ?? null;
    if (sectionClash) return { add: null, problem: `${s.sectionId} already has ${sectionClash} then` };
    if (inf.inst) {
      const c = clashWith(inf.inst);
      if (c) return { add: null, problem: `its instructor already teaches ${c} then` };
    }
    const placed = (room: number): { add: Add | null; problem: string | null } => {
      const add = { i: k, day: pin.day, slot: st, room };
      const others = sameDayClash(add, []);
      if (!others) return { add, problem: null };
      const times = others.map((m) => formatClock(grid.start + m.start * slot)).join(" and ");
      return { add: null, problem: `${s.code} already meets on ${DAY_LONG_NAMES[pin.day]} at ${times}, and ${SAME_DAY_RULE}` };
    };
    if (!s.getsRoom) return placed(-1);
    const word = roomWord(s.roomType);
    if (pin.roomId === null) {
      if (pick === "greedy") {
        const same = sameDayRoom(inf, pin.day);
        const r = same !== null && free(roomOcc[same]!, base, inf.len) ? same : bestRoom(inf, [base]);
        return r < 0 ? { add: null, problem: `no ${word} is free then` } : placed(r);
      }
      const plan = solvePeriod(pin.day, st, k);
      const assigned = plan?.get(k);
      return assigned === undefined ? { add: null, problem: `no ${word} is free then` } : placed(assigned);
    }
    const r = roomIndex.get(pin.roomId);
    if (r === undefined) return { add: null, problem: "its room is no longer in the room list" };
    const room = rooms[r]!;
    if (room.type !== s.roomType) return { add: null, problem: `${room.name} is not ${withArticle(word)}` };
    if (room.capacity < s.students) return { add: null, problem: `${room.name} seats only ${room.capacity}` };
    for (let n = 0; n < inf.len; n++) if (roomOcc[r]![base + n] === -1) return { add: null, problem: `${room.name} is blocked then` };
    const roomClash = clashWith(roomOcc[r]!);
    if (roomClash && pick === "greedy") return { add: null, problem: `${room.name} already has ${roomClash} then` };
    if (roomClash && pick === "hungarian") {
      let movable = false;
      for (let n = 0; n < inf.len; n++) {
        const mark = roomOcc[r]![base + n]!;
        if (mark <= 0) continue;
        const o = recs[mark - 1]!;
        movable = o.day === pin.day && o.slot === st && infos[o.i]!.s.getsRoom && lockedRoom(o.i, o.day) === null;
        if (!movable) return { add: null, problem: `${room.name} already has ${infos[o.i]!.s.code} then` };
      }
      const plan = solvePeriod(pin.day, st, k);
      if (!plan || plan.get(k) !== r) return { add: null, problem: `no ${word} is free then` };
    }
    return placed(r);
  };

  sessions.forEach((s, k) => {
    const pin = pins[s.id];
    if (!pin) return;
    const { add, problem } = pinProblem(k, pin);
    if (add && commitAdds([add], true)) return;
    if (add) {
      unplaced.set(k, {
        reason: `Pinned to ${describeSlot(pin.day, pin.start, pin.start + s.minutes)}, but no ${roomWord(s.roomType)} is free then.`,
        fixes: ["Unpin it", "Drag it to a free time"],
      });
    } else {
      unplaced.set(k, {
        reason: `Pinned to ${describeSlot(pin.day, pin.start, pin.start + s.minutes)}, but ${problem}.`,
        fixes: ["Unpin it", "Drag it to a free time"],
      });
    }
  });

  for (const members of unitLists) {
    const open = members.filter((k) => !pins[sessions[k]!.id]);
    if (open.length === 0) continue;
    const groups = groupsOf(open);
    if (placeGroups(groups)) continue;
    for (const g of groups) {
      if (placeGroups([g])) continue;
      if (trySwap(g)) {
        swaps++;
        continue;
      }
      const why = diagnose(g);
      for (const k of g) unplaced.set(k, why);
    }
  }

  const placements: Placement[] = [];
  const unplacedList: UnplacedSession[] = [];
  sessions.forEach((s, k) => {
    const id = placedBy[k]!;
    if (id >= 0) {
      const r = recs[id]!;
      placements.push({
        sessionId: s.id,
        day: r.day,
        start: grid.start + r.slot * slot,
        roomId: r.room >= 0 ? rooms[r.room]!.id : null,
        pinned: r.pinned,
      });
    } else {
      const why = unplaced.get(k) ?? { reason: "It could not be placed.", fixes: [] };
      unplacedList.push({ sessionId: s.id, ...why });
    }
  });
  return { placements, unplaced: unplacedList, swaps, elapsedMs: performance.now() - t0 };
}
