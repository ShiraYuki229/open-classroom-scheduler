import { describe, expect, it } from "vitest";
import {
  dayEndChoices,
  dayStartChoices,
  DEFAULT_GRID,
  DEFAULT_SETUP,
  labGroups,
  normalizeGrid,
  overSoftCap,
  parseBlocks,
  parseClock,
  periodBlocks,
  periodMarks,
  sectionsNeeded,
  snapDayEnd,
} from "./setup";

describe("caps and overflow", () => {
  it("defaults to a lecture cap of 30, a lab cap of 24, and 10% overflow", () => {
    expect([DEFAULT_SETUP.lectureCap, DEFAULT_SETUP.labCap, DEFAULT_SETUP.overflow]).toEqual([30, 24, 0.1]);
  });

  it("splits a section into lab groups of at most the lab cap", () => {
    expect(labGroups(40, 24)).toBe(2);
    expect(labGroups(24, 24)).toBe(1);
    expect(labGroups(25, 24)).toBe(2);
    expect(labGroups(49, 24)).toBe(3);
    expect(labGroups(1, 24)).toBe(1);
    expect(labGroups(0, 24)).toBe(1);
  });

  it("opens a section for every cap plus overflow of enrollment, rounded up", () => {
    expect(sectionsNeeded(40, 30, 0.1)).toBe(2);
    expect(sectionsNeeded(33, 30, 0.1)).toBe(1);
    expect(sectionsNeeded(34, 30, 0.1)).toBe(2);
    expect(sectionsNeeded(95, 30, 0.1)).toBe(3);
    expect(sectionsNeeded(36, 30, 0.2)).toBe(1);
    expect(sectionsNeeded(31, 30, 0)).toBe(2);
    expect(sectionsNeeded(0, 30, 0.1)).toBe(0);
  });

  it("counts a section as over its soft cap only past the overflow allowance", () => {
    expect(overSoftCap(33, 30, 0.1)).toBe(false);
    expect(overSoftCap(34, 30, 0.1)).toBe(true);
    expect(overSoftCap(40, 30, 0.2)).toBe(true);
    expect(overSoftCap(36, 30, 0.2)).toBe(false);
    expect(overSoftCap(31, 30, 0)).toBe(true);
    expect(overSoftCap(5, 0, 0.1)).toBe(false);
  });

  it("reads 24-hour and AM/PM clock times", () => {
    expect(["07:30 AM", "12:00 PM", "12:30 AM", "09:00 PM", "13:30", "9"].map(parseClock)).toEqual([450, 720, 30, 1260, 810, 540]);
    expect(["13:00 PM", "7:75", "noon", ""].map(parseClock)).toEqual([null, null, null, null]);
  });
});

describe("drawing the period grid", () => {
  it("shades every whole period a blocked time touches", () => {
    const { blocks } = parseBlocks("Wed 12:00-13:00; Fri 15:00-17:00; Mon 6:00-7:45");
    expect(periodBlocks(DEFAULT_GRID, blocks)).toEqual([
      { day: 0, start: 450, end: 540 },
      { day: 2, start: 720, end: 810 },
      { day: 4, start: 900, end: 1080 },
    ]);
  });

  it("labels each period start and the day end, and nothing when no period fits", () => {
    expect(periodMarks(DEFAULT_GRID)).toEqual([450, 540, 630, 720, 810, 900, 990, 1080, 1170, 1260]);
    expect(periodMarks({ ...DEFAULT_GRID, start: 450, end: 480 })).toEqual([]);
  });
});

describe("choosing the teaching day on the period template", () => {
  it("offers only period starts that leave a period before 21:00, and ends a whole number of periods later", () => {
    expect(dayStartChoices(90)).toEqual([450, 540, 630, 720, 810, 900, 990, 1080, 1170]);
    expect(dayEndChoices(450, 90)).toEqual([540, 630, 720, 810, 900, 990, 1080, 1170, 1260]);
    expect(dayEndChoices(1170, 90)).toEqual([1260]);
  });

  it("keeps the latest end not after the current one when the start changes, with at least one period", () => {
    expect(snapDayEnd(540, 1080, 90)).toBe(1080);
    expect(snapDayEnd(630, 1080, 90)).toBe(1080);
    expect(snapDayEnd(540, 1100, 90)).toBe(1080);
    expect(snapDayEnd(990, 900, 90)).toBe(1080);
  });

  it("snaps a saved day that is off the template onto it", () => {
    expect(normalizeGrid({ ...DEFAULT_GRID, start: 420, end: 1260 })).toMatchObject({ start: 450, end: 1260 });
    expect(normalizeGrid({ ...DEFAULT_GRID, start: 480, end: 1200 })).toMatchObject({ start: 450, end: 1170 });
    expect(normalizeGrid({ ...DEFAULT_GRID, start: 1200, end: 1230 })).toMatchObject({ start: 1170, end: 1260 });
    expect(normalizeGrid({ ...DEFAULT_GRID, end: 1080 })).toEqual({ ...DEFAULT_GRID, end: 1080 });
  });
});
