/// <reference types="node" />
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { BS_PROGRAMS, cleanCurriculum } from "./curriculum";
import {
  activeOffTermSections,
  isAbolished,
  isUndergraduate,
  labGroups,
  meetingOnPeriodGrid,
  overSoftCap,
  parseRegistrarXlsx,
  sectionsNeeded,
  summarizeRegistrar,
} from "./registrar";
import { DEFAULT_WEIGHTS, prioritize } from "./priority";
import { schedule } from "./scheduler";
import { buildTerm } from "./sessions";
import { DEFAULT_SETUP } from "./setup";
import { inflateRaw, unzipFiles, zipFiles } from "./zip";

const sample = parseRegistrarXlsx(readFileSync("src/data/registrar-sample.xlsx"), "registrar-sample.xlsx");

describe("reading the sample registrar file", () => {
  it("reads the title lines and 12 section rows, 2 of them abolished", () => {
    expect(sample.asOf).toBe("2026-01-15 09:00:00 AM");
    expect(sample.heading).toContain("2026-1ST - Undergraduate");
    expect(sample.sections.length).toBe(12);
    expect(sample.sections.filter(isAbolished).length).toBe(2);
  });

  it("trims cells and reads numbers", () => {
    const intro = sample.sections.find((s) => s.course === "ENG101" && s.section === "A01")!;
    expect(intro).toMatchObject({ degree: "ENG", type: "STANDARD", title: "SAMPLE INTRO TO ENGINEERING" });
    expect(sample.sections.filter((s) => s.degree === "GE").map((s) => `${s.course} ${s.section}`)).toEqual([
      "GED101 A10",
      "GED101 B11",
    ]);
    expect(sample.sections.every((s) => Number.isInteger(s.maxSlots) && s.maxSlots > 0)).toBe(true);
  });

  it("keeps each line of a multi-line cell as its own meeting", () => {
    const active = sample.sections.filter((s) => !isAbolished(s));
    expect(active.flatMap((s) => s.meetings).length).toBe(11);
    const multi = active.filter((s) => s.meetings.length > 1);
    expect(multi.map((s) => `${s.course} ${s.section}`)).toEqual(["ENG201 A03"]);
    const first = multi[0]!;
    expect(first.meetings.map((m) => [m.day, m.start, m.end, m.room])).toEqual([
      ["S", "07:30 AM", "10:30 AM", "HALL-201"],
      ["F", "06:00 PM", "07:30 PM", "HALL-204"],
    ]);
    expect(first.meetings.map((m) => [m.startMinutes, m.endMinutes])).toEqual([
      [450, 630],
      [1080, 1170],
    ]);
  });

  it("finds every meeting line on the 90-minute period grid", () => {
    const summary = summarizeRegistrar(sample, DEFAULT_SETUP.overflow);
    expect(summary.meetings).toBe(11);
    expect(summary.meetingsOnPeriodGrid).toBe(11);
  });

  it("counts 9 active undergraduate sections, 3 of them off-term, and none over the cap at 10% overflow", () => {
    expect(summarizeRegistrar(sample, 0.1)).toEqual({
      rows: 12,
      abolished: 2,
      meetings: 11,
      meetingsOnPeriodGrid: 11,
      undergraduate: 9,
      offTerm: 3,
      overSoftCap: 0,
    });
    expect(sample.sections.filter((s) => !isAbolished(s) && isUndergraduate(s)).length).toBe(9);
    expect(activeOffTermSections(sample).every((s) => s.section.startsWith("E"))).toBe(true);
  });

  it("splits 40 students into 2 lab groups at a lab cap of 24, and opens 2 sections for 40 at a cap of 30 with 10% overflow", () => {
    expect(labGroups(40, 24)).toBe(2);
    expect(sectionsNeeded(40, 30, 0.1)).toBe(2);
    expect(overSoftCap(40, 30, 0.1)).toBe(true);
  });
});

describe("period grid check", () => {
  const m = (start: number | null, end: number | null) => ({ day: "M", start: "", end: "", room: "", startMinutes: start, endMinutes: end });

  it("accepts whole periods from 7:30 to 21:00 and rejects the rest", () => {
    expect(meetingOnPeriodGrid(m(450, 540))).toBe(true);
    expect(meetingOnPeriodGrid(m(450, 990))).toBe(true);
    expect(meetingOnPeriodGrid(m(1170, 1260))).toBe(true);
    expect(meetingOnPeriodGrid(m(420, 510))).toBe(false);
    expect(meetingOnPeriodGrid(m(450, 510))).toBe(false);
    expect(meetingOnPeriodGrid(m(1170, 1350))).toBe(false);
    expect(meetingOnPeriodGrid(m(null, 540))).toBe(false);
  });
});

describe("reading ZIP archives", () => {
  const text = new TextEncoder().encode("Course,Section\n".repeat(400) + "ENG102,E01\n");

  it.each([0, 1, 9])("inflates DEFLATE data at zlib level %i", (level) => {
    expect(inflateRaw(deflateRawSync(text, { level }))).toEqual(text);
  });

  it("reads back the stored archives the export writes", () => {
    const files = unzipFiles(zipFiles([{ name: "a/b.csv", data: text }]));
    expect([...files.keys()]).toEqual(["a/b.csv"]);
    expect(files.get("a/b.csv")).toEqual(text);
  });

  it("refuses a file that is not a ZIP archive", () => {
    expect(() => parseRegistrarXlsx(text)).toThrow("not a ZIP archive");
  });
});

describe("off-term sections in the term plan", () => {
  const curriculum = cleanCurriculum(curriculumCsv);
  const plan = buildTerm({ curriculum, setup: DEFAULT_SETUP, includedPrograms: [...BS_PROGRAMS], electiveChoices: {}, registrar: sample });
  const offTerm = plan.sections.filter((s) => s.kind === "off-term");

  it("adds off-term rows whose courses are in the sample curriculum and skips the rest", () => {
    expect(offTerm.map((s) => s.id).sort()).toEqual(["ENG102 E01", "PHY101L E02"]);
    const notInCurriculum = plan.skipped.filter((s) => s.reason === "not in the curriculum of the included programs");
    expect(notInCurriculum.map((s) => s.cohort)).toEqual(["ZZZ999 E03"]);
  });

  it("still reads enrollment and max slots from the registrar file", () => {
    const row = (course: string, section: string) => sample.sections.find((s) => s.course === course && s.section === section)!;
    expect([row("ENG102", "E01").enrolled, row("ENG102", "E01").maxSlots]).toEqual([12, 30]);
    expect([row("PHY101L", "E02").enrolled, row("PHY101L", "E02").maxSlots]).toEqual([0, 24]);
  });

  it("schedules the sample Term 1 block sections without registrar matches", () => {
    const order = prioritize(plan, curriculum, DEFAULT_SETUP, DEFAULT_WEIGHTS, {});
    const result = schedule({
      sessions: plan.sessions,
      units: order.units,
      rooms: DEFAULT_SETUP.rooms,
      grid: DEFAULT_SETUP.grid,
      pins: {},
    });
    expect(plan.sessions.length).toBeGreaterThan(100);
    expect(result.placements.length + result.unplaced.length).toBe(plan.sessions.length);
  });

  it("leaves the plan unchanged without a registrar file", () => {
    const without = buildTerm({ curriculum, setup: DEFAULT_SETUP, includedPrograms: [...BS_PROGRAMS], electiveChoices: {} });
    expect(plan.sections.filter((s) => s.kind === "block")).toEqual(without.sections);
    expect(plan.sessions.slice(0, without.sessions.length)).toEqual(without.sessions);
  });
});
