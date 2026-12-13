import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { BS_PROGRAMS, cleanCurriculum, periodsFor } from "./curriculum";
import { buildTerm } from "./sessions";
import { DEFAULT_SETUP, guessLabRoomType, parseBlocks, roomsFromCsv, roomsToCsv, SAMPLE_ROOMS, type Setup } from "./setup";

const curriculum = cleanCurriculum(curriculumCsv);
const term = (setup: Partial<Setup> = {}) =>
  buildTerm({
    curriculum,
    setup: { ...DEFAULT_SETUP, ...setup },
    includedPrograms: [...BS_PROGRAMS],
    electiveChoices: {},
  });

describe("Term 1 with default inputs", () => {
  const plan = term();
  const countBySection = Object.fromEntries(
    plan.sections.map((s) => [s.id, plan.sessions.filter((x) => x.sectionId === s.id).length]),
  );

  it("produces the expected session count for each section", () => {
    expect(countBySection).toEqual({
      "BSENG 1-A": 17,
      "BSENG 2-A": 17,
      "BSENG 3-A": 18,
      "BSENG 4-A": 5,
      "BSMFG 1-A": 17,
      "BSMFG 2-A": 17,
      "BSMFG 3-A": 18,
      "BSMFG 4-A": 5,
      "BSENR 1-A": 17,
      "BSENR 2-A": 17,
      "BSENR 3-A": 18,
      "BSENR 4-A": 5,
    });
    expect(plan.sessions.length).toBe(171);
    expect(plan.sessions.filter((s) => s.kind === "lab").length).toBe(54);
  });

  it("uses the version mapping Year N → 2027 − N", () => {
    expect(Object.fromEntries(plan.sections.filter((s) => s.program === "BSENG").map((s) => [s.year, s.version]))).toEqual({
      1: 2026,
      2: 2025,
      3: 2024,
      4: 2023,
    });
  });

  it("leaves zero-hour graduate mentoring off the timetable", () => {
    const termGrad = buildTerm({
      curriculum,
      setup: { ...DEFAULT_SETUP, term: 1 },
      includedPrograms: ["DENG"],
      electiveChoices: {},
    });
    expect(termGrad.skipped).toContainEqual(
      expect.objectContaining({ code: "DENG801-1", reason: "no contact hours" }),
    );
    expect(termGrad.sessions.some((s) => s.code === "DENG801-1")).toBe(false);
  });

  it("rounds hours to whole periods and shows the rounding", () => {
    const phy = plan.sessions.filter((s) => s.code === "PHY101" && s.sectionId === "BSENG 1-A");
    expect(phy.map((s) => s.minutes)).toEqual([90, 90]);
    expect(phy[0]!.roundingNote).toBe("2.34 h a week rounded up to 3 h (2 periods)");
    const ged = plan.sessions.filter((s) => s.code === "GED101" && s.sectionId === "BSENG 1-A");
    expect(ged.map((s) => [s.id.split("|")[2], s.minutes])).toEqual([
      ["lec1", 90],
      ["lec2", 90],
      ["lec3", 90],
    ]);
    expect(ged[0]!.roundingNote).toBeNull();
  });

  it("schedules a lecture and its lab as one unit", () => {
    const lec = plan.sessions.find((s) => s.code === "PHY101" && s.sectionId === "BSENG 1-A")!;
    const lab = plan.sessions.find((s) => s.code === "PHY101L" && s.sectionId === "BSENG 1-A")!;
    expect(lec.unitId).toBe(lab.unitId);
    expect(lab.partnerCode).toBe("PHY101");
    expect(lab.coupledNote).toBe("lecture-lab pair with PHY101");
  });

  it("gives rooms only to ENG-owned courses by default", () => {
    expect(plan.sessions.find((s) => s.code === "ENG101")!.getsRoom).toBe(true);
    expect(plan.sessions.find((s) => s.code === "PHY101L")!.getsRoom).toBe(false);
    expect(plan.sessions.find((s) => s.code === "MATH101")!.getsRoom).toBe(false);
  });
});

describe("setup inputs", () => {
  it("computes sections from enrollment at the lecture cap plus overflow", () => {
    const withEnrollment = (enrollment: number, overflow = DEFAULT_SETUP.overflow) =>
      term({
        overflow,
        sections: { ...DEFAULT_SETUP.sections, BSENG: { ...DEFAULT_SETUP.sections.BSENG, "1": { count: 1, enrollment } } },
      }).sections.filter((s) => s.program === "BSENG" && s.year === 1);
    const bseng1 = withEnrollment(95);
    expect(bseng1.map((s) => s.id)).toEqual(["BSENG 1-A", "BSENG 1-B", "BSENG 1-C"]);
    expect(bseng1.every((s) => s.students === 32 && s.kind === "block")).toBe(true);
    expect(withEnrollment(66).map((s) => s.students)).toEqual([33, 33]);
    expect(withEnrollment(67).map((s) => s.students)).toEqual([23, 23, 23]);
    expect(withEnrollment(67, 0.2).map((s) => s.students)).toEqual([34, 34]);
  });

  it.each([
    [4.5, 3],
    [3.0, 2],
    [1.5, 1],
    [3.5, 2],
    [2.34, 2],
    [2.25, 2],
    [0.5, 1],
    [7.5, 5],
    [9, 6],
  ])("turns %s weekly hours into %s periods of 90 minutes", (hours, periods) => {
    expect(periodsFor(hours, 90)).toBe(periods);
  });

  it("makes a 9-hour lab one 6-period block for each lab group", () => {
    const lab = curriculum.entries.find((e) => e.code === "ENG120L" && e.version === 2026)!;
    expect(lab.labHours).toBe(9);
    const plan = buildTerm({ curriculum, setup: { ...DEFAULT_SETUP, term: 2 }, includedPrograms: ["BSENG"], electiveChoices: {} });
    const sessions = plan.sessions.filter((s) => s.entryId === lab.id && s.kind === "lab");
    expect(sessions.map((s) => [s.id.split("|")[2], s.minutes, s.roundingNote])).toEqual([
      ["lab1", 540, null],
      ["lab2", 540, null],
    ]);
  });

  it("splits a 40-student section's lab into 2 lab groups at a lab cap of 24, and keeps lectures whole", () => {
    const sessions = term().sessions.filter((s) => s.sectionId === "BSENG 1-A" && s.unitId.includes("+"));
    const lab = sessions.filter((s) => s.code === "PHY101L");
    expect(lab.map((s) => [s.id.split("|")[2], s.meeting, s.meetings, s.students, s.attendees])).toEqual([
      ["lab1", 1, 2, 20, ["BSENG 1-A group 1"]],
      ["lab2", 2, 2, 20, ["BSENG 1-A group 2"]],
    ]);
    const lectures = sessions.filter((s) => s.code === "PHY101");
    expect(lectures.length).toBe(2);
    for (const s of lectures) expect([s.students, s.attendees]).toEqual([40, ["BSENG 1-A group 1", "BSENG 1-A group 2"]]);
    expect(new Set([...lab, ...lectures].map((s) => s.unitId)).size).toBe(1);
  });

  it("sizes lab groups as evenly as it can, and keeps one group at or under the lab cap", () => {
    const sizes = (sectionSize: number, labCap = 24) =>
      term({ sectionSize, labCap })
        .sessions.filter((s) => s.sectionId === "BSENG 1-A" && s.code === "PHY101L")
        .map((s) => s.students);
    expect(sizes(41)).toEqual([21, 20]);
    expect(sizes(49)).toEqual([17, 16, 16]);
    expect(sizes(24)).toEqual([24]);
    expect(sizes(40, 40)).toEqual([40]);
    const whole = term({ sectionSize: 24 }).sessions.find((s) => s.sectionId === "BSENG 1-A")!;
    expect(whole.attendees).toEqual(["BSENG 1-A"]);
  });

  it("guesses lab room types from department and title", () => {
    const g = (code: string, title: string, owners: string[]) => guessLabRoomType({ code, title, owners }).type;
    expect(g("PHY101L", "SAMPLE PHYSICS LAB 1", ["PHYSICS"])).toBe("physics-lab");
    expect(g("CM011L", "SAMPLE CHEMISTRY LAB", ["SCI"])).toBe("chemistry-lab");
    expect(g("CAD101L", "SAMPLE COMPUTER-AIDED DRAFTING", ["DRAW"])).toBe("computer-lab");
    expect(g("EE101L", "SAMPLE ELECTRICAL LAB", ["ELEC"])).toBe("electrical-lab");
    expect(g("ENG120L", "SAMPLE WORKSHOP PRACTICE 1", ["ENG"])).toBe("eng-lab");
    expect(g("CIVIC101", "SAMPLE NATIONAL SERVICE 1", ["CIVIC"])).toBe("lecture");
  });

  it("applies a room-type override", () => {
    const term2 = buildTerm({
      curriculum,
      setup: { ...DEFAULT_SETUP, term: 2, roomTypeOverrides: { ENG120L: "computer-lab" } },
      includedPrograms: ["BSENG"],
      electiveChoices: {},
    });
    const lab = term2.sessions.find((s) => s.code === "ENG120L")!;
    expect(lab.roomType).toBe("computer-lab");
    expect(lab.roomTypeNote).toBe("set by you");
  });

  it("round-trips rooms through CSV export and import", () => {
    const rooms = [
      ...SAMPLE_ROOMS,
      {
        id: "room:big-hall",
        name: "Big Hall",
        type: "lecture" as const,
        capacity: 120,
        building: 'North, "B"',
        blocked: parseBlocks("Wed 12:00-13:00; Fri 15:30-17:00").blocks,
      },
    ];
    const back = roomsFromCsv(roomsToCsv(rooms));
    expect(back.errors).toEqual([]);
    expect(back.rooms).toEqual(rooms);
  });

  it("reports bad rows when importing rooms", () => {
    const { errors } = roomsFromCsv("Name,Type,Capacity\nX,Sauna,10\nY,Lecture room,-3\n");
    expect(errors).toEqual(['Line 2: unknown room type "Sauna".', "Line 3: capacity must be a positive number."]);
  });
});
