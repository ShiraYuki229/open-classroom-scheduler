import { DEFAULT_GRID, overSoftCap, parseClock } from "./setup";
import { unzipFiles } from "./zip";

// The cap rules live in setup.ts, which sizes block sections with them and cannot import this module back.
export { labGroups, overSoftCap, sectionsNeeded } from "./setup";

export interface RegistrarMeeting {
  day: string;
  start: string;
  end: string;
  room: string;
  startMinutes: number | null;
  endMinutes: number | null;
}

export interface RegistrarSection {
  course: string;
  section: string;
  degree: string;
  maxSlots: number;
  reservedSlots: number;
  enrolled: number;
  remarks: string;
  type: string;
  instructor: string;
  title: string;
  meetings: RegistrarMeeting[];
}

export interface RegistrarFile {
  name: string;
  asOf: string | null;
  heading: string | null;
  sections: RegistrarSection[];
}

const COLUMNS = {
  course: "Course",
  section: "Section",
  degree: "Degree",
  maxSlots: "Max Slots",
  reservedSlots: "Res. Slots",
  enrolled: "Enrolled Student",
  remarks: "Remarks",
  type: "Type",
  instructor: "Instructor",
  days: "Days",
  start: "Start Time",
  end: "End Time",
  rooms: "Rooms",
  title: "Course_Title",
} as const;
type Column = keyof typeof COLUMNS;

/** Sample degree codes and the curriculum program each belongs to. GE takes its program from the curriculum row. */
const DEGREE_PROGRAM: Record<string, string | null> = { ENG: "BSENG", MFG: "BSMFG", ENR: "BSENR", GE: null };

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function xmlText(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, e: string) => {
    if (e[0] !== "#") return XML_ENTITIES[e] ?? whole;
    return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)));
  });
}

function richText(xml: string): string {
  const runs = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g);
  return [...runs].map((t) => xmlText(t[1] ?? "")).join("");
}

function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function sheetRows(xml: string, strings: readonly string[]): string[][] {
  const rows: string[][] = [];
  for (const row of xml.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: string[] = [];
    for (const c of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Z]+)\d+"/.exec(c[1]!)?.[1];
      const type = /\bt="(\w+)"/.exec(c[1]!)?.[1];
      const body = c[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
      const value = type === "s" ? (strings[Number(v)] ?? "") : type === "inlineStr" ? richText(body) : xmlText(v);
      cells[ref ? columnIndex(ref) : cells.length] = value;
    }
    rows.push(Array.from(cells, (x) => x ?? ""));
  }
  return rows;
}

function headerIndex(row: readonly string[]): Record<Column, number> | null {
  const names = row.map((h) => h.trim().toLowerCase());
  const index = {} as Record<Column, number>;
  for (const [key, label] of Object.entries(COLUMNS) as [Column, string][]) {
    index[key] = names.indexOf(label.toLowerCase());
    if (index[key] < 0) return null;
  }
  return index;
}

function meetingsOf(days: string, starts: string, ends: string, rooms: string): RegistrarMeeting[] {
  const lines = (v: string) => (v === "" ? [] : v.split(/\r?\n/).map((x) => x.trim()));
  const columns = [lines(days), lines(starts), lines(ends), lines(rooms)] as const;
  const n = Math.max(...columns.map((c) => c.length));
  return Array.from({ length: n }, (_, k) => {
    const [day, start, end, room] = columns.map((c) => (c.length === 1 ? c[0]! : (c[k] ?? ""))) as [string, string, string, string];
    return { day, start, end, room, startMinutes: parseClock(start), endMinutes: parseClock(end) };
  });
}

const count = (v: string) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Reads a registrar workbook (.xlsx). Uses the first sheet with the registrar
 * columns; the rows above its header are title lines. A cell with several lines holds one meeting per line.
 */
export function parseRegistrarXlsx(bytes: ArrayBuffer | Uint8Array, name = "registrar.xlsx"): RegistrarFile {
  const files = unzipFiles(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const decoder = new TextDecoder();
  const xmlOf = (path: string) => {
    const data = files.get(path);
    return data ? decoder.decode(data) : "";
  };
  const strings = [...xmlOf("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => richText(m[1]!));
  const sheets = [...files.keys()]
    .map((path) => ({ path, n: /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(path)?.[1] }))
    .filter((s): s is { path: string; n: string } => s.n !== undefined)
    .sort((a, b) => Number(a.n) - Number(b.n));

  for (const sheet of sheets) {
    const rows = sheetRows(xmlOf(sheet.path), strings);
    const at = rows.findIndex((r) => headerIndex(r) !== null);
    if (at < 0) continue;
    const index = headerIndex(rows[at]!)!;
    const titles = rows.slice(0, at).map((r) => r.find((c) => c.trim() !== "")?.trim() ?? "").filter(Boolean);
    const asOfLine = titles.find((t) => /^as of /i.test(t));
    const sections = rows.slice(at + 1).flatMap((cells): RegistrarSection[] => {
      const get = (key: Column) => (cells[index[key]] ?? "").trim();
      if (!get("course")) return [];
      return [
        {
          course: get("course"),
          section: get("section"),
          degree: get("degree"),
          maxSlots: count(get("maxSlots")),
          reservedSlots: count(get("reservedSlots")),
          enrolled: count(get("enrolled")),
          remarks: get("remarks"),
          type: get("type"),
          instructor: get("instructor"),
          title: get("title"),
          meetings: meetingsOf(get("days"), get("start"), get("end"), get("rooms")),
        },
      ];
    });
    return {
      name,
      asOf: asOfLine ? asOfLine.replace(/^as of /i, "") : null,
      heading: titles.filter((t) => t !== asOfLine).join(" · ") || null,
      sections,
    };
  }
  throw new Error(`No sheet has the registrar columns (${Object.values(COLUMNS).join(", ")}).`);
}

export function isAbolished(s: RegistrarSection): boolean {
  return s.remarks === "ABOLISHED";
}

export function isUndergraduate(s: RegistrarSection): boolean {
  return Object.hasOwn(DEGREE_PROGRAM, s.degree);
}

export function programForDegree(degree: string): string | null {
  return DEGREE_PROGRAM[degree] ?? null;
}

/** Off-term sections carry the registrar's `E` section prefix. */
export function activeOffTermSections(file: RegistrarFile): RegistrarSection[] {
  return file.sections.filter((s) => !isAbolished(s) && isUndergraduate(s) && s.section.startsWith("E"));
}

export function meetingOnPeriodGrid(m: RegistrarMeeting, slotMinutes = DEFAULT_GRID.slotMinutes): boolean {
  const { startMinutes: start, endMinutes: end } = m;
  if (start === null || end === null || end <= start) return false;
  return start >= DEFAULT_GRID.start && end <= DEFAULT_GRID.end && (start - DEFAULT_GRID.start) % slotMinutes === 0 && (end - start) % slotMinutes === 0;
}

export interface RegistrarSummary {
  rows: number;
  abolished: number;
  meetings: number;
  meetingsOnPeriodGrid: number;
  undergraduate: number;
  offTerm: number;
  overSoftCap: number;
}

/** Counts over the sections that are not abolished; caps are checked on undergraduate sections only. */
export function summarizeRegistrar(file: RegistrarFile, overflow: number): RegistrarSummary {
  const active = file.sections.filter((s) => !isAbolished(s));
  const meetings = active.flatMap((s) => s.meetings);
  const undergraduate = active.filter(isUndergraduate);
  return {
    rows: file.sections.length,
    abolished: file.sections.length - active.length,
    meetings: meetings.length,
    meetingsOnPeriodGrid: meetings.filter((m) => meetingOnPeriodGrid(m)).length,
    undergraduate: undergraduate.length,
    offTerm: activeOffTermSections(file).length,
    overSoftCap: undergraduate.filter((s) => overSoftCap(s.enrolled, s.maxSlots, overflow)).length,
  };
}
