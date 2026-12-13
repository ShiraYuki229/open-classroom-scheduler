import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { parseCsv } from "./csv";
import { BS_PROGRAMS, cleanCurriculum } from "./curriculum";
import {
  fileSafe,
  ROOM_CSV_HEADER,
  roomTimetableCsv,
  SECTION_CSV_HEADER,
  sectionTimetableCsv,
  UNPLACED_CSV_HEADER,
  unplacedCsv,
  type ExportData,
} from "./export";
import { DEFAULT_WEIGHTS, prioritize } from "./priority";
import { schedule } from "./scheduler";
import { buildTerm } from "./sessions";
import { DEFAULT_SETUP, type Setup } from "./setup";
import { crc32, zipFiles } from "./zip";

const curriculum = cleanCurriculum(curriculumCsv);

function exportFor(setup: Setup): ExportData {
  const term = buildTerm({ curriculum, setup, includedPrograms: [...BS_PROGRAMS], electiveChoices: {} });
  const order = prioritize(term, curriculum, setup, DEFAULT_WEIGHTS, {});
  const result = schedule({ sessions: term.sessions, units: order.units, rooms: setup.rooms, grid: setup.grid, pins: {} });
  return { sessions: term.sessions, sections: term.sections, rooms: setup.rooms, placements: result.placements, unplaced: result.unplaced };
}

describe("timetable CSV export", () => {
  const data = exportFor({ ...DEFAULT_SETUP, term: 2 });

  it("writes one row per BSENG 1-A session, in day and time order", () => {
    const rows = parseCsv(sectionTimetableCsv(data, ["BSENG 1-A"]));
    expect(rows[0]).toEqual([...SECTION_CSV_HEADER]);
    const body = rows.slice(1);
    expect(body.length).toBeGreaterThan(10);
    for (const r of body) {
      expect(r.length).toBe(SECTION_CSV_HEADER.length);
      expect(r[0]).toBe("BSENG 1-A");
      expect(r[2]).toMatch(/^\d{1,2}:\d{2}$/);
    }
    const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const keys = body.map((r) => days.indexOf(r[1]!) * 10000 + Number(r[2]!.replace(":", "")));
    expect(keys).toEqual([...keys].sort((a, b) => a - b));
    const labs = body.filter((r) => r[4] === "ENG120L");
    expect(labs.map((r) => r[6]).sort()).toEqual(["Lab group 1 of 2", "Lab group 2 of 2"]);
    for (const lab of labs) {
      expect(lab.slice(7, 12)).toEqual(["9", lab[8], "ENG Building", "Engineering lab", "ENG"]);
      expect(lab[8]).toMatch(/^ENG Lab \d$/);
    }
    const service = body.find((r) => r[4] === "MATH102")!;
    expect(service.slice(8, 12)).toEqual(["", "", "", "MATH"]);
  });

  it("writes every placed session to the combined section file", () => {
    const rows = parseCsv(sectionTimetableCsv(data));
    expect(rows.length - 1).toBe(data.placements.length);
    expect(new Set(rows.slice(1).map((r) => r[0])).size).toBe(data.sections.length);
  });

  it("writes only roomed sessions to the room file, grouped by room", () => {
    const rows = parseCsv(roomTimetableCsv(data));
    expect(rows[0]).toEqual([...ROOM_CSV_HEADER]);
    expect(rows.length - 1).toBe(data.placements.filter((p) => p.roomId).length);
    const lab1 = parseCsv(roomTimetableCsv(data, ["room:eng-lab-1"])).slice(1);
    expect(lab1.length).toBeGreaterThan(0);
    expect(lab1.every((r) => r[0] === "ENG Lab 1" && r[2] === "Engineering lab")).toBe(true);
  });

  it("keeps commas, quotes and line breaks intact through a spreadsheet round trip", () => {
    const tricky = {
      ...data,
      sessions: data.sessions.map((s, k) => (k === 0 ? { ...s, title: 'Statics, "Part 1"\nand dynamics' } : s)),
    };
    const rows = parseCsv(sectionTimetableCsv(tricky));
    expect(rows.some((r) => r[5] === 'Statics, "Part 1"\nand dynamics')).toBe(true);
    expect(rows.every((r) => r.length === SECTION_CSV_HEADER.length)).toBe(true);
  });

  it("lists unplaced sessions with their reasons", () => {
    const rooms = DEFAULT_SETUP.rooms.filter((r) => r.type !== "eng-lab");
    const missing = exportFor({ ...DEFAULT_SETUP, term: 2, rooms });
    const rows = parseCsv(unplacedCsv(missing));
    expect(rows[0]).toEqual([...UNPLACED_CSV_HEADER]);
    expect(rows.length - 1).toBe(missing.unplaced.length);
    expect(rows[1]![6]).toContain("There is no engineering lab");
    expect(rows[1]![7]).toContain("Add an engineering lab on the Setup screen");
  });

  it("makes safe file names", () => {
    expect(fileSafe("BSENG 1-A")).toBe("BSENG 1-A");
    expect(fileSafe('Lab: "A/B"')).toBe("Lab- -A-B-");
  });
});

describe("ZIP archive of per-section files", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("The quick brown fox jumps over the lazy dog"))).toBe(0x414fa339);
  });

  it("stores each file so it reads back byte for byte", () => {
    const enc = new TextEncoder();
    const files = [
      { name: "BSENG 1-A.csv", data: enc.encode("a,b\r\n1,2\r\n") },
      { name: "Sección 2.csv", data: enc.encode("\uFEFFx\r\n") },
    ];
    const zip = zipFiles(files, new Date(2026, 10, 24, 12, 30, 0));
    const view = new DataView(zip.buffer);
    const endAt = zip.length - 22;
    expect(view.getUint32(endAt, true)).toBe(0x06054b50);
    expect(view.getUint16(endAt + 10, true)).toBe(2);
    let at = view.getUint32(endAt + 16, true);
    const dec = new TextDecoder();
    for (const f of files) {
      expect(view.getUint32(at, true)).toBe(0x02014b50);
      const nameLen = view.getUint16(at + 28, true);
      const localAt = view.getUint32(at + 42, true);
      expect(dec.decode(zip.slice(at + 46, at + 46 + nameLen))).toBe(f.name);
      const size = view.getUint32(localAt + 18, true);
      const localNameLen = view.getUint16(localAt + 26, true);
      const data = zip.slice(localAt + 30 + localNameLen, localAt + 30 + localNameLen + size);
      expect(data).toEqual(f.data);
      expect(view.getUint32(localAt + 14, true)).toBe(crc32(f.data));
      at += 46 + nameLen;
    }
  });
});
