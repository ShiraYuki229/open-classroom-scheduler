/// <reference types="node" />
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRegistrarXlsx } from "../domain/registrar";
import { DEFAULT_GRID, DEFAULT_SETUP } from "../domain/setup";
import { base64ToBytes, bytesToBase64, DEFAULT_STATE, restoreState } from "./store";

describe("restoring a saved state", () => {
  it("replaces a version 1 grid with the 90-minute period grid and keeps pins", () => {
    const v1 = {
      setup: { ...DEFAULT_SETUP, term: 2, grid: { days: [0, 1, 2, 3, 4], start: 7 * 60, end: 21 * 60, blocked: [] } },
      timetable: { pins: { x: { day: 0, start: 7 * 60, roomId: null } }, saved: null },
    };
    const state = restoreState(JSON.stringify(v1));
    expect(state.setup.grid).toEqual(DEFAULT_GRID);
    expect(state.setup.term).toBe(2);
    expect(state.timetable.pins).toEqual(v1.timetable.pins);
  });

  it("drops a version 1 saved timetable, whose times are off the period grid, and keeps pins", () => {
    const pins = { "BSENG 1-A|L1|lec1": { day: 0, start: 420, roomId: "room:eng-301" } };
    const saved = {
      placements: [{ sessionId: "BSENG 1-A|L1|lec1", day: 0, start: 420, roomId: "room:eng-301", pinned: true }],
      unplaced: [],
      swaps: 0,
      elapsedMs: 5,
      inputKey: "k",
      term: 1,
      generatedAt: 1,
      roundTripMs: 9,
    };
    const v1 = { setup: { ...DEFAULT_SETUP, grid: { days: [0, 1, 2, 3, 4, 5], start: 420, end: 1260, blocked: [] } }, timetable: { pins, saved } };
    const state = restoreState(JSON.stringify(v1));
    expect(state.timetable.saved).toBeNull();
    expect(state.timetable.pins).toEqual(pins);
  });

  it("snaps a saved day that is off the period template and drops the saved timetable", () => {
    const pins = { x: { day: 1, start: 420, roomId: null } };
    const saved = { placements: [], unplaced: [], swaps: 0, elapsedMs: 1, inputKey: "k", term: 1, generatedAt: 1, roundTripMs: 1 };
    const grid = { ...DEFAULT_GRID, days: [0, 1, 2], start: 420, end: 1230 };
    const state = restoreState(JSON.stringify({ setup: { ...DEFAULT_SETUP, grid }, timetable: { pins, saved } }));
    expect(state.setup.grid).toEqual({ ...DEFAULT_GRID, days: [0, 1, 2], start: 450, end: 1170 });
    expect(state.timetable).toEqual({ pins, saved: null });
  });

  it("fills in the caps and an empty registrar file for a state saved before them", () => {
    const { lectureCap: _l, labCap: _b, overflow: _o, ...setup } = DEFAULT_SETUP;
    const { registrar: _r, ...data } = DEFAULT_STATE.data;
    const state = restoreState(JSON.stringify({ setup: { ...setup, term: 3 }, data }));
    expect([state.setup.term, state.setup.lectureCap, state.setup.labCap, state.setup.overflow]).toEqual([3, 30, 24, 0.1]);
    expect(state.data.registrar).toBeNull();
  });

  it("stores a registrar file as base64 and reads the same sample sections back", () => {
    const bytes = new Uint8Array(readFileSync("src/data/registrar-sample.xlsx"));
    const stored = { name: "registrar-sample.xlsx", base64: bytesToBase64(bytes) };
    const state = restoreState(JSON.stringify({ data: { registrar: stored } }));
    expect(state.data.registrar).toEqual(stored);
    const file = parseRegistrarXlsx(base64ToBytes(state.data.registrar!.base64), state.data.registrar!.name);
    expect(file.sections).toHaveLength(12);
    expect(file.asOf).toBe("2026-01-15 09:00:00 AM");
  });

  it("drops a registrar value that is not a named base64 file", () => {
    const state = restoreState(JSON.stringify({ data: { registrar: { name: "x.xlsx", sections: [] } } }));
    expect(state.data.registrar).toBeNull();
  });

  it("keeps a grid that already has a period length", () => {
    const grid = { ...DEFAULT_GRID, days: [0, 2, 4], end: 18 * 60 };
    const state = restoreState(JSON.stringify({ setup: { ...DEFAULT_SETUP, grid } }));
    expect(state.setup.grid).toEqual(grid);
    expect(restoreState(null)).toBe(DEFAULT_STATE);
  });
});
