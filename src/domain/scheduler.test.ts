import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { BS_PROGRAMS, cleanCurriculum } from "./curriculum";
import { FACTORS, MAX_BOOST, prioritize, type Weights } from "./priority";
import { mulberry32 } from "./random";
import { schedule, scheduleWithGreedyRooms, type Placement, type ScheduleInput } from "./scheduler";
import { buildTerm, type Session } from "./sessions";
import { DEFAULT_SETUP, YEAR_LEVELS, type Grid, type Room, type Setup } from "./setup";
import { validateTimetable } from "./validate";

const curriculum = cleanCurriculum(curriculumCsv);

function setupFor(term: number, sectionsPerCohort: number, rooms = DEFAULT_SETUP.rooms): Setup {
  const sections: Setup["sections"] = {};
  for (const p of BS_PROGRAMS) {
    sections[p] = {};
    for (const y of YEAR_LEVELS) sections[p][String(y)] = { count: sectionsPerCohort, enrollment: null };
  }
  return { ...DEFAULT_SETUP, term, sections, rooms };
}

function inputFor(setup: Setup, weights?: Weights, boosts: Record<string, number> = {}): ScheduleInput {
  const term = buildTerm({ curriculum, setup, includedPrograms: [...BS_PROGRAMS], electiveChoices: {} });
  const order = prioritize(term, curriculum, setup, weights ?? { factors: Object.fromEntries(FACTORS.map((f) => [f.id, f.defaultWeight])) as Weights["factors"], boostEnabled: true }, boosts);
  return { sessions: term.sessions, units: order.units, rooms: setup.rooms, grid: setup.grid, pins: {} };
}

function randomWeights(rand: () => number): Weights {
  return {
    factors: Object.fromEntries(FACTORS.map((f) => [f.id, Math.floor(rand() * 11)])) as Weights["factors"],
    boostEnabled: rand() < 0.7,
  };
}

function randomBoosts(rand: () => number, sessions: readonly Session[]): Record<string, number> {
  const codes = [...new Set(sessions.map((s) => s.code))];
  const boosts: Record<string, number> = {};
  for (const code of codes) if (rand() < 0.15) boosts[code] = Math.floor(rand() * (2 * MAX_BOOST + 1)) - MAX_BOOST;
  return boosts;
}

function expectSound(input: ScheduleInput) {
  const result = schedule(input);
  expect(validateTimetable(input.sessions, input.rooms, input.grid, result.placements)).toEqual([]);
  const ids = [...result.placements.map((p) => p.sessionId), ...result.unplaced.map((u) => u.sessionId)];
  expect(ids.length).toBe(input.sessions.length);
  expect(new Set(ids).size).toBe(input.sessions.length);
  for (const u of result.unplaced) expect(u.reason.length).toBeGreaterThan(10);
  return result;
}

const PERIOD_STARTS = [7.5, 9, 10.5, 12, 13.5, 15, 16.5, 18, 19.5].map((h) => h * 60);

function meetingPatterns(sessions: readonly Session[], placements: readonly Placement[]) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const lectures = new Map<string, { p: Placement; s: Session }[]>();
  for (const p of placements) {
    const s = byId.get(p.sessionId)!;
    if (s.kind !== "lecture") continue;
    const key = `${s.sectionId}|${s.entryId}`;
    lectures.set(key, [...(lectures.get(key) ?? []), { p, s }]);
  }
  const patterns = new Map<string, string>();
  const broken: string[] = [];
  for (const [key, list] of lectures) {
    const runs: number[] = [];
    for (const day of new Set(list.map((x) => x.p.day))) {
      const sameDay = list.filter((x) => x.p.day === day).sort((a, b) => a.p.start - b.p.start);
      for (let k = 1; k < sameDay.length; k++) {
        const prev = sameDay[k - 1]!;
        const cur = sameDay[k]!;
        if (cur.p.start !== prev.p.start + prev.s.minutes || cur.p.roomId !== prev.p.roomId) broken.push(`${key} day ${day}`);
      }
      runs.push(sameDay.reduce((n, x) => n + x.s.minutes / 90, 0));
    }
    patterns.set(key, runs.sort((a, b) => b - a).join("+"));
  }
  return { patterns, broken };
}

describe("90-minute periods", () => {
  it.each([1, 2, 3])("starts every Term %i session at a period start and ends it on a period boundary", (term) => {
    const input = inputFor(setupFor(term, 1));
    const result = expectSound(input);
    const byId = new Map(input.sessions.map((s) => [s.id, s]));
    expect(result.placements.length).toBeGreaterThan(50);
    for (const p of result.placements) {
      const s = byId.get(p.sessionId)!;
      expect(PERIOD_STARTS, p.sessionId).toContain(p.start);
      expect(s.minutes % 90, p.sessionId).toBe(0);
      expect(p.start + s.minutes, p.sessionId).toBeLessThanOrEqual(21 * 60);
    }
  });

  it.each([1, 2, 3].flatMap((term) => [1, 3].map((n) => ({ term, n }))))(
    "places each lecture's meetings on different days or back to back in one room (Term $term, $n section(s))",
    ({ term, n }) => {
      const input = inputFor(setupFor(term, n));
      const result = schedule(input);
      const { patterns, broken } = meetingPatterns(input.sessions, result.placements);
      expect(broken).toEqual([]);
      const threes = input.sessions.filter((s) => s.kind === "lecture" && s.meetings === 3 && s.meeting === 1);
      expect(threes.length).toBeGreaterThan(5);
      const placed = new Set(result.placements.map((p) => p.sessionId));
      const counts = new Map<string, number>();
      let partial = 0;
      for (const s of threes) {
        const meetings = [1, 2, 3].map((m) => s.id.replace(/lec1$/, `lec${m}`));
        if (!meetings.every((id) => placed.has(id))) {
          partial += meetings.some((id) => placed.has(id)) ? 1 : 0;
          continue;
        }
        const pattern = patterns.get(`${s.sectionId}|${s.entryId}`)!;
        expect(["1+1+1", "2+1", "3"]).toContain(pattern);
        counts.set(pattern, (counts.get(pattern) ?? 0) + 1);
      }
      console.log(`Term ${term}, ${n} section(s): 3-period lecture patterns`, Object.fromEntries(counts), `partly placed ${partial}`);
      expect(partial).toBeLessThanOrEqual(1);
    },
  );

  it("places the 9-hour lab ENG120L as one 6-period block on one day when it fits", () => {
    const input = inputFor(setupFor(2, 1));
    const result = expectSound(input);
    const labs = input.sessions.filter((s) => s.code === "ENG120L");
    expect(labs.length).toBeGreaterThan(0);
    expect(labs.every((lab) => lab.minutes === 540)).toBe(true);
    const at = new Map(result.placements.map((p) => [p.sessionId, p]));
    const placed = labs.filter((lab) => at.has(lab.id));
    expect(placed.length).toBeGreaterThan(0);
    for (const lab of placed) {
      expect(PERIOD_STARTS.slice(0, 4)).toContain(at.get(lab.id)!.start);
    }
  });
});

describe("generated timetables never break a hard rule", () => {
  const cases = [1, 2, 3].flatMap((term) => [1, 3].map((n) => ({ term, n })));
  it.each(cases)("Term $term with $n section(s) per cohort, random weights and boosts", ({ term, n }) => {
    const rand = mulberry32(term * 100 + n);
    const setup = setupFor(term, n);
    const base = inputFor(setup);
    const runs = n === 1 ? 10 : 4;
    const unplacedCounts: number[] = [];
    for (let run = 0; run < runs; run++) {
      const input = inputFor(setup, randomWeights(rand), randomBoosts(rand, base.sessions));
      unplacedCounts.push(expectSound(input).unplaced.length);
    }
    console.log(`Term ${term}, ${n} section(s): ${base.sessions.length} sessions, unplaced per run ${unplacedCounts.join(" ")}`);
  });
});

describe("determinism and speed", () => {
  it("gives the same timetable and room assignment for the same inputs", () => {
    const input = inputFor(setupFor(2, 3));
    const a = schedule(input);
    const b = schedule(structuredClone(input));
    expect(b.placements).toEqual(a.placements);
    expect(b.placements.map((p) => [p.sessionId, p.roomId])).toEqual(a.placements.map((p) => [p.sessionId, p.roomId]));
    expect(b.unplaced).toEqual(a.unplaced);
    expect(b.swaps).toBe(a.swaps);
  });

  it("generates a term with 3 sections per cohort in under 2 seconds", () => {
    for (const term of [1, 2, 3]) {
      const input = inputFor(setupFor(term, 3));
      schedule(input);
      const t0 = performance.now();
      const result = schedule(input);
      const ms = performance.now() - t0;
      console.log(`Term ${term}, 3 sections per cohort: ${input.sessions.length} sessions in ${ms.toFixed(0)} ms, ${result.unplaced.length} unplaced, ${result.swaps} swaps`);
      expect(ms).toBeLessThan(2000);
    }
  });
});

describe("preferences on the default setup", () => {
  const input = inputFor(setupFor(2, 1));
  const result = schedule(input);
  const byId = new Map(input.sessions.map((s) => [s.id, s]));
  const at = new Map(result.placements.map((p) => [p.sessionId, p]));

  it("places nearly every Term 2 session with the sample rooms and one section per cohort", () => {
    expect(result.unplaced.length).toBeLessThanOrEqual(12);
    expect(result.placements.length).toBeGreaterThan(result.unplaced.length);
  });


  it("puts most labs on the same day as their lecture or the next day", () => {
    const labs = input.sessions.filter((s) => s.kind === "lab");
    let near = 0;
    let paired = 0;
    for (const lab of labs) {
      const lectures = input.sessions.filter((s) => s.unitId === lab.unitId && s.kind === "lecture");
      if (lectures.length === 0) continue;
      paired++;
      const d = at.get(lab.id)!.day;
      if (lectures.some((l) => d === at.get(l.id)!.day || d === at.get(l.id)!.day + 1)) near++;
    }
    console.log(`labs near their lecture: ${near}/${paired}`);
    expect(paired).toBeGreaterThan(10);
    expect(near / paired).toBeGreaterThanOrEqual(0.8);
  });

  it("keeps each student group's days short, with no gap over 3 hours", () => {
    const byGroupDay = new Map<string, { start: number; end: number; s: Session }[]>();
    for (const p of result.placements) {
      const s = byId.get(p.sessionId)!;
      for (const a of s.attendees) {
        const key = `${a}|${p.day}`;
        const list = byGroupDay.get(key) ?? [];
        list.push({ start: p.start, end: p.start + s.minutes, s });
        byGroupDay.set(key, list);
      }
    }
    const long: string[] = [];
    const gaps: string[] = [];
    let limited = 0;
    for (const [key, list] of byGroupDay) {
      list.sort((x, y) => x.start - y.start);
      for (let k = 1; k < list.length; k++) {
        const gap = list[k]!.start - list[k - 1]!.end;
        if (gap > 180) gaps.push(`${key} ${gap / 60} h before ${list[k]!.s.code}`);
      }
      if (list.some((x) => x.s.kind === "lab" && x.s.minutes >= 4 * 90)) continue;
      limited++;
      const load = list.reduce((n, x) => n + x.end - x.start, 0);
      if (load > 480) long.push(`${key} ${load / 60} h`);
    }
    console.log(`over 8 h: ${long.length}/${limited}`, long, `gaps over 3 h: ${gaps.length}/${byGroupDay.size}`, gaps);
    expect(gaps).toEqual([]);
    expect(long.length / limited).toBeLessThanOrEqual(0.1);
  });
});

describe("Unplaced reasons", () => {
  it("explains labs with no room of their type", () => {
    const rooms = DEFAULT_SETUP.rooms.filter((r) => r.type !== "eng-lab");
    const input = inputFor(setupFor(2, 1, rooms));
    const result = expectSound(input);
    const engLabs = input.sessions.filter((s) => s.getsRoom && s.roomType === "eng-lab");
    expect(engLabs.length).toBeGreaterThan(0);
    const reasons = new Map(result.unplaced.map((u) => [u.sessionId, u]));
    for (const s of engLabs) {
      const u = reasons.get(s.id)!;
      expect(u.reason).toContain("There is no engineering lab in the room list");
      expect(u.fixes[0]).toBe("Add an engineering lab on the Setup screen");
    }
  });

  it("explains labs that no longer fit when a lab room is removed", () => {
    const rooms = DEFAULT_SETUP.rooms.filter((r) => r.name !== "ENG Lab 2" && r.name !== "ENG Lab 3");
    const input = inputFor(setupFor(2, 1, rooms));
    const result = expectSound(input);
    console.log(result.unplaced.map((u) => `${u.sessionId}: ${u.reason}`));
    expect(result.unplaced.length).toBeGreaterThan(0);
    const byId = new Map(input.sessions.map((s) => [s.id, s]));
    for (const u of result.unplaced) {
      expect(byId.get(u.sessionId)!.roomType).toBe("eng-lab");
      expect(u.reason).toMatch(/engineering lab/i);
    }
  });
});

describe("Hungarian room step", () => {
  const lecture = (id: string, sectionId: string, students: number): Session => ({
    id,
    sectionId,
    program: "BSENG",
    year: 1,
    entryId: id,
    code: id,
    title: id,
    department: "ENG",
    owners: ["ENG"],
    kind: "lecture",
    meeting: 1,
    meetings: 1,
    minutes: 90,
    weeklyHours: 1.5,
    roundingNote: null,
    roomType: "lecture",
    roomTypeNote: "lecture",
    getsRoom: true,
    unitId: id,
    partnerCode: null,
    coupledNote: null,
    students,
    attendees: [sectionId],
    instructorId: null,
  });

  it("gives a later section the only room it fits by moving the earlier lecture", () => {
    const engHall: Room = { id: "room:eng-hall", name: "ENG", type: "lecture", capacity: 50, building: "ENG", blocked: [] };
    const anx: Room = { id: "room:anx", name: "ANX", type: "lecture", capacity: 40, building: "Annex", blocked: [] };
    const grid: Grid = { days: [0], start: 7.5 * 60, end: 10.5 * 60, slotMinutes: 90, blocked: [] };
    const sessions = [lecture("HOME", "S1", 30), lecture("S", "S1", 30), lecture("T", "S2", 42)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "T", sessionIds: ["T"] }],
      rooms: [engHall, anx],
      grid,
      pins: {
        HOME: { day: 0, start: 7.5 * 60, roomId: engHall.id },
        S: { day: 0, start: 9 * 60, roomId: null },
      },
    };
    const greedy = scheduleWithGreedyRooms(input);
    const hung = schedule(input);
    expect(greedy.unplaced.map((u) => u.sessionId)).toEqual(["T"]);
    expect(hung.unplaced).toEqual([]);
    const at = Object.fromEntries(hung.placements.map((p) => [p.sessionId, p]));
    expect(at.HOME).toMatchObject({ roomId: engHall.id, pinned: true });
    expect(at.S!.roomId).toBe(anx.id);
    expect(at.T!.roomId).toBe(engHall.id);
    expect(at.S!.start).toBe(at.T!.start);
    expect(validateTimetable(sessions, [engHall, anx], grid, hung.placements)).toEqual([]);
  });

  it("breaks an equal room cost by room id", () => {
    const low: Room = { id: "room:a", name: "A", type: "lecture", capacity: 40, building: "B", blocked: [] };
    const high: Room = { id: "room:b", name: "B", type: "lecture", capacity: 40, building: "B", blocked: [] };
    const sessions = [lecture("S", "S1", 30)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "S", sessionIds: ["S"] }],
      rooms: [high, low],
      grid: { days: [0], start: 7.5 * 60, end: 9 * 60, slotMinutes: 90, blocked: [] },
      pins: {},
    };
    expect(schedule(input).placements[0]!.roomId).toBe("room:a");
    expect(scheduleWithGreedyRooms(input).placements[0]!.roomId).toBe("room:b");
  });

  it("leaves no more sessions unplaced than the greedy room picker on the built-in curriculum", () => {
    for (const term of [1, 2, 3]) {
      for (const n of [1, 3]) {
        const input = inputFor(setupFor(term, n));
        const greedy = scheduleWithGreedyRooms(input).unplaced.length;
        const hung = expectSound(input).unplaced.length;
        console.log(`Term ${term}, ${n} section(s): greedy unplaced ${greedy}, hungarian ${hung}`);
        expect(hung).toBeLessThanOrEqual(greedy);
      }
    }
  });
});

describe("one-swap repair", () => {
  const room: Room = { id: "room:r1", name: "R1", type: "lecture", capacity: 40, building: "B", blocked: [] };
  const make = (id: string, sectionId: string, minutes: number, getsRoom: boolean): Session => ({
    id,
    sectionId,
    program: "BSENG",
    year: 1,
    entryId: id,
    code: id,
    title: id,
    department: "ENG",
    owners: ["ENG"],
    kind: "lecture",
    meeting: 1,
    meetings: 1,
    minutes,
    weeklyHours: minutes / 60,
    roundingNote: null,
    roomType: "lecture",
    roomTypeNote: "lecture",
    getsRoom,
    unitId: id,
    partnerCode: null,
    coupledNote: null,
    students: 30,
    attendees: [sectionId],
    instructorId: null,
  });

  it("moves a placed session to make room for one that fits nowhere", () => {
    const sessions = [make("P", "S1", 60, false), make("A", "S1", 60, true), make("B", "S2", 120, true)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "A", sessionIds: ["A"] }, { unitId: "B", sessionIds: ["B"] }],
      rooms: [room],
      grid: { days: [0], start: 7 * 60, end: 10 * 60, slotMinutes: 60, blocked: [] },
      pins: { P: { day: 0, start: 7 * 60, roomId: null } },
    };
    const result = expectSound(input);
    expect(result.unplaced).toEqual([]);
    expect(result.swaps).toBe(1);
    const at = Object.fromEntries(result.placements.map((p) => [p.sessionId, p.start / 60]));
    expect(at).toEqual({ P: 7, A: 9, B: 7 });
  });

  it("places a lecture's meetings at different times when no shared time is free", () => {
    const meeting = (m: number): Session => ({ ...make(`L|lec${m}`, "S1", 90, false), entryId: "L", meeting: m, meetings: 2, unitId: "L" });
    const sessions = [make("P1", "S1", 90, false), make("P2", "S1", 90, false), meeting(1), meeting(2)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "L", sessionIds: ["L|lec1", "L|lec2"] }],
      rooms: [room],
      grid: { days: [0, 3], start: 7 * 60, end: 10 * 60, slotMinutes: 90, blocked: [] },
      pins: { P1: { day: 0, start: 7 * 60, roomId: null }, P2: { day: 3, start: 8.5 * 60, roomId: null } },
    };
    const result = expectSound(input);
    expect(result.unplaced).toEqual([]);
    const at = Object.fromEntries(result.placements.map((p) => [p.sessionId, [p.day, p.start / 60]]));
    expect([at["L|lec1"], at["L|lec2"]].sort()).toEqual([
      [0, 8.5],
      [3, 7],
    ]);
  });

  it("keeps a lecture's meetings on one day only as a back-to-back run in one room", () => {
    const rooms: Room[] = [room, { ...room, id: "room:r2", name: "R2" }];
    const meeting = (m: number): Session => ({ ...make(`L|lec${m}`, "S1", 90, true), entryId: "L", meeting: m, meetings: 3, unitId: "L" });
    const sessions = [make("P", "S1", 90, false), meeting(1), meeting(2), meeting(3)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "L", sessionIds: ["L|lec1", "L|lec2", "L|lec3"] }],
      rooms,
      grid: { days: [0], start: 7.5 * 60, end: 21 * 60, slotMinutes: 90, blocked: [] },
      pins: { P: { day: 0, start: 12 * 60, roomId: null } },
    };
    const result = expectSound(input);
    expect(result.unplaced).toEqual([]);
    const { patterns, broken } = meetingPatterns(sessions, result.placements);
    expect(broken).toEqual([]);
    expect(patterns.get("S1|L")).toBe("3");
  });

  it("explains a meeting whose only free times break the same-day rule", () => {
    const meeting = (m: number): Session => ({ ...make(`L|lec${m}`, "S1", 90, true), code: "CM011", entryId: "L", meeting: m, meetings: 2, unitId: "L" });
    const blocked = [9, 12, 15, 18].map((h) => ({ day: 0, start: h * 60, end: h * 60 + 90 }));
    const input: ScheduleInput = {
      sessions: [meeting(1), meeting(2)],
      units: [{ unitId: "L", sessionIds: ["L|lec1", "L|lec2"] }],
      rooms: [room],
      grid: { ...DEFAULT_SETUP.grid, days: [0], blocked },
      pins: {},
    };
    const result = expectSound(input);
    expect(result.placements.map((p) => p.sessionId)).toEqual(["L|lec1"]);
    expect(result.unplaced).toEqual([
      {
        sessionId: "L|lec2",
        reason:
          "CM011 for S1 already meets on Monday, and its other free times there are not right next to that meeting in the same room. Two meetings of one lecture can share a day only back to back in the same room.",
        fixes: ["Add another teaching day", "Free the period next to its other meeting", "Lower the priority of S1's other classes"],
      },
    ]);
  });

  it("reports a pin that is not at the start of a period", () => {
    const input: ScheduleInput = {
      sessions: [make("A", "S1", 90, false)],
      units: [{ unitId: "A", sessionIds: ["A"] }],
      rooms: [room],
      grid: DEFAULT_SETUP.grid,
      pins: { A: { day: 0, start: 8 * 60, roomId: null } },
    };
    const result = schedule(input);
    expect(result.unplaced[0]!.reason).toBe("Pinned to Mon 8:00–9:30, but that time is not at the start of a period.");
  });

  it("gives up and explains when no single move helps", () => {
    const sessions = [make("P", "S1", 60, false), make("A", "S1", 60, true), make("B", "S2", 180, true)];
    const input: ScheduleInput = {
      sessions,
      units: [{ unitId: "A", sessionIds: ["A"] }, { unitId: "B", sessionIds: ["B"] }],
      rooms: [room],
      grid: { days: [0], start: 7 * 60, end: 10 * 60, slotMinutes: 60, blocked: [] },
      pins: { P: { day: 0, start: 7 * 60, roomId: null } },
    };
    const result = expectSound(input);
    expect(result.unplaced.map((u) => u.sessionId)).toEqual(["B"]);
    expect(result.unplaced[0]!.reason).toBe("No lecture room has 3 hours free in a row.");
  });
});
