import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { BS_PROGRAMS, cleanCurriculum } from "./curriculum";
import { DEFAULT_WEIGHTS, FACTORS, prioritize, type FactorId, type Weights } from "./priority";
import { buildTerm } from "./sessions";
import { DEFAULT_SETUP, type Setup } from "./setup";
import { mulberry32 } from "./random";

const curriculum = cleanCurriculum(curriculumCsv);
const planFor = (setup: Setup) =>
  buildTerm({ curriculum, setup, includedPrograms: [...BS_PROGRAMS], electiveChoices: {} });
const weightsWith = (factors: Partial<Record<FactorId, number>>, boostEnabled = true): Weights => ({
  factors: { ...DEFAULT_WEIGHTS.factors, ...factors },
  boostEnabled,
});
const LAB_ROOMS = new Set(["eng-lab", "computer-lab", "physics-lab", "chemistry-lab", "electrical-lab"]);

describe("priority factors on known courses", () => {
  const term1 = planFor(DEFAULT_SETUP);
  const order1 = prioritize(term1, curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, {});

  it("scores lab room types higher on scarcity than lecture rooms", () => {
    const labs = order1.scored.filter((s) => LAB_ROOMS.has(s.session.roomType));
    const lectures = order1.scored.filter((s) => s.session.roomType === "lecture");
    expect(labs.length).toBeGreaterThan(0);
    expect(Math.max(...labs.map((s) => s.factors.scarcity))).toBeGreaterThan(
      Math.max(...lectures.map((s) => s.factors.scarcity)),
    );
  });

  it("scores bottleneck courses above zero when they have dependents", () => {
    const bottlenecked = order1.scored.filter((s) => s.factors.bottleneck > 0);
    expect(bottlenecked.length).toBeGreaterThan(0);
    expect(order1.scored.find((s) => s.session.code === "MATH101")!.factors.bottleneck).toBeGreaterThan(0);
  });

  it("scores Year 4 highest on graduating year and long labs highest on long block", () => {
    const y4 = order1.scored.find((s) => s.session.year === 4)!;
    const y1 = order1.scored.find((s) => s.session.year === 1)!;
    expect(y4.factors.graduating).toBe(1);
    expect(y1.factors.graduating).toBe(0.25);
    const longest = order1.scored.reduce((a, b) => (b.session.minutes > a.session.minutes ? b : a));
    expect(longest.factors.longBlock).toBe(1);
  });

  it("marks lecture-lab pairs and co-requisites as coupled", () => {
    expect(order1.scored.find((s) => s.session.code === "PHY101")!.factors.coupled).toBe(1);
    expect(order1.scored.find((s) => s.session.code === "GED101")!.factors.coupled).toBe(0);
  });

  it("counts sections taking the same course", () => {
    expect(order1.scored.find((s) => s.session.code === "MATH101")!.factors.manySections).toBe(1);
    const unique = order1.scored.find((s) => s.session.code === "ENG3ME");
    expect(unique).toBeTruthy();
    expect(unique!.factors.manySections).toBeCloseTo(1 / 3, 5);
  });

  it("places a lab's lecture right after it in the order", () => {
    const ids = order1.scored.map((s) => s.session.id);
    const lab = term1.sessions.find((s) => s.code === "PHY101L" && s.sectionId === "BSENG 1-A")!;
    const members = order1.scored.filter((s) => s.session.unitId === lab.unitId).map((s) => ids.indexOf(s.session.id));
    expect(members.length).toBeGreaterThan(2);
    expect(Math.max(...members) - Math.min(...members)).toBe(members.length - 1);
    expect(order1.scored[Math.min(...members)]!.session.id).toBe(lab.id);
  });
});

describe("scores", () => {
  const term1 = planFor(DEFAULT_SETUP);

  it("stay within 0 to 100 for random weights and boosts", () => {
    const rand = mulberry32(42);
    const codes = [...new Set(term1.sessions.map((s) => s.code))];
    for (let run = 0; run < 60; run++) {
      const factors = Object.fromEntries(FACTORS.map((f) => [f.id, Math.round(rand() * 10)])) as Record<FactorId, number>;
      const boosts = Object.fromEntries(codes.filter(() => rand() < 0.3).map((c) => [c, Math.round(rand() * 10) - 5]));
      const order = prioritize(term1, curriculum, DEFAULT_SETUP, { factors, boostEnabled: rand() < 0.7 }, boosts);
      for (const s of order.scored) {
        expect(s.score).toBeGreaterThanOrEqual(0);
        expect(s.score).toBeLessThanOrEqual(100);
        for (const f of FACTORS) {
          expect(s.factors[f.id]).toBeGreaterThanOrEqual(0);
          expect(s.factors[f.id]).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("are 0 when every weight is 0 and boosts are off", () => {
    const zero = Object.fromEntries(FACTORS.map((f) => [f.id, 0])) as Record<FactorId, number>;
    const order = prioritize(term1, curriculum, DEFAULT_SETUP, { factors: zero, boostEnabled: false }, {});
    expect(order.scored.every((s) => s.score === 0)).toBe(true);
  });

  it("move lab sessions to the top when room scarcity is raised, and drop them at 0", () => {
    const onlyScarcity = prioritize(
      term1,
      curriculum,
      DEFAULT_SETUP,
      weightsWith({ scarcity: 10, coupled: 0, longBlock: 0, graduating: 0, bottleneck: 0, enrollment: 0, manySections: 0 }),
      {},
    );
    const leads = onlyScarcity.scored.filter((s) => s.unitLead);
    const labLeads = leads.filter((s) => LAB_ROOMS.has(s.session.roomType));
    expect(leads.slice(0, labLeads.length).every((s) => LAB_ROOMS.has(s.session.roomType))).toBe(true);

    const scarceTypes = new Set(labLeads.filter((s) => s.factors.scarcity >= 0.5).map((s) => s.session.roomType));
    expect(scarceTypes.size).toBeGreaterThan(0);
    const rankOfScarceLabs = (w: Weights) => {
      const order = prioritize(term1, curriculum, DEFAULT_SETUP, w, {});
      const ranks = order.scored.flatMap((s, i) => (scarceTypes.has(s.session.roomType) ? [i] : []));
      return ranks.reduce((a, b) => a + b, 0) / ranks.length;
    };
    expect(rankOfScarceLabs(weightsWith({ scarcity: 10 }))).toBeLessThan(rankOfScarceLabs(weightsWith({ scarcity: 0 })));
  });

  it("apply a manual boost of 5 points per step", () => {
    const base = prioritize(term1, curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, {});
    const boosted = prioritize(term1, curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, { GED101: 2 });
    const before = base.scored.find((s) => s.session.code === "GED101")!.score;
    const after = boosted.scored.find((s) => s.session.code === "GED101")!.score;
    expect(after - before).toBeCloseTo(10, 6);
    const off = prioritize(term1, curriculum, DEFAULT_SETUP, weightsWith({}, false), { GED101: 2 });
    expect(off.scored.find((s) => s.session.code === "GED101")!.score).toBeCloseTo(before, 6);
  });

  it("break ties by fewest possible slots, then course code", () => {
    const zero = Object.fromEntries(FACTORS.map((f) => [f.id, 0])) as Record<FactorId, number>;
    const order = prioritize(term1, curriculum, DEFAULT_SETUP, { factors: zero, boostEnabled: false }, {});
    const leads = order.scored.filter((s) => s.unitLead);
    for (let i = 1; i < leads.length; i++) {
      const a = leads[i - 1]!;
      const b = leads[i]!;
      expect(a.possibleSlots < b.possibleSlots || (a.possibleSlots === b.possibleSlots && a.session.code <= b.session.code)).toBe(true);
    }
  });

  it("give the same order for the same inputs", () => {
    const a = prioritize(term1, curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, { MATH101: 1 }).scored.map((s) => s.session.id);
    const b = prioritize(planFor(DEFAULT_SETUP), curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, { MATH101: 1 }).scored.map((s) => s.session.id);
    expect(a).toEqual(b);
  });

  it("orders by enrollment largest first when every other weight is 0", () => {
    const emptyYears = Object.fromEntries([1, 2, 3, 4].map((y) => [String(y), { count: 0, enrollment: null }]));
    const uneven: Setup = {
      ...DEFAULT_SETUP,
      sections: {
        ...DEFAULT_SETUP.sections,
        BSENG: {
          "1": { count: 1, enrollment: null },
          "2": { count: 1, enrollment: 15 },
          "3": { count: 0, enrollment: null },
          "4": { count: 0, enrollment: null },
        },
        BSMFG: emptyYears,
        BSENR: emptyYears,
      },
    };
    const term = planFor(uneven);
    const sizes = [...new Set(term.sessions.map((s) => s.students))];
    expect(sizes).toEqual(expect.arrayContaining([40, 15]));
    const onlyEnrollment = Object.fromEntries(FACTORS.map((f) => [f.id, f.id === "enrollment" ? 10 : 0])) as Record<
      FactorId,
      number
    >;
    const order = prioritize(term, curriculum, uneven, { factors: onlyEnrollment, boostEnabled: false }, {});
    const leads = order.scored.filter((s) => s.unitLead);
    for (let i = 1; i < leads.length; i++) {
      expect(leads[i - 1]!.session.students).toBeGreaterThanOrEqual(leads[i]!.session.students);
    }
    expect(leads[0]!.session.students).toBe(40);
    expect(leads[0]!.factors.enrollment).toBe(1);
  });
});
