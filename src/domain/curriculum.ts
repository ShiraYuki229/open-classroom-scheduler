import { parseCsv } from "./csv";

export const CSV_COLUMNS = [
  "Year",
  "Term",
  "Code",
  "Title",
  "Lec Hrs",
  "Lab Hrs",
  "Credit Units",
  "Prerequisites",
  "Co-requisites",
  "Paired",
  "Care Taker",
  "Curriculum Year",
  "Program",
] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];

export const BS_PROGRAMS = ["BSENG", "BSMFG", "BSENR"] as const;
export const GRADUATE_PROGRAMS = ["MSENG", "MSENG-O", "DENG"] as const;

export type NoClassroomReason = "zero-hours" | "ojt" | "dissertation";

export interface RawRow {
  /** 1-based line number in the CSV file; the header is line 1. */
  line: number;
  fields: Record<CsvColumn, string>;
}

export interface CurriculumEntry {
  id: string;
  line: number;
  program: string;
  version: number;
  year: number | null;
  term: number | null;
  code: string;
  rawCode: string;
  title: string;
  rawTitle: string;
  lecHours: number;
  labHours: number;
  units: number;
  prerequisites: string[];
  prerequisiteNotes: string[];
  corequisites: string[];
  department: string;
  rawDepartment: string;
  owners: string[];
  isElectivePlaceholder: boolean;
  isElectivePool: boolean;
  noClassroom: NoClassroomReason | null;
}

export interface CleaningRules {
  departmentAliases: Record<string, string>;
  referenceFixes: Record<string, string>;
}

export const DEFAULT_DEPARTMENT_ALIASES: Record<string, string> = {
  "HUM - A": "HUM",
  "HUM  - A": "HUM",
  "HMA-1": "HUM",
  ENGD: "ENG",
  "": "ENG",
};

export const DEFAULT_CLEANING_RULES: CleaningRules = {
  departmentAliases: DEFAULT_DEPARTMENT_ALIASES,
  referenceFixes: {},
};

export interface FlaggedReference {
  value: string;
  kind: "missing-code" | "lowercase-code";
  rows: number;
  usedBy: string[];
  suggestion: string | null;
  fixedTo: string | null;
}

export interface LectureLabPair {
  lectureCode: string;
  labCode: string;
  inCorequisites: boolean;
}

export interface HealthIssue {
  id: string;
  title: string;
  count: number;
  unit: "rows" | "codes" | "values";
  handling: string;
  examples: string[];
}

export interface HealthReport {
  rows: number;
  distinctCodes: number;
  programs: { program: string; rows: number }[];
  versions: number[];
  kinds: { lectureOnly: number; labOnly: number; both: number; zeroHours: number };
  sharedByAllBsPrograms: number;
  pairs: LectureLabPair[];
  pairsAsWritten: number;
  issues: HealthIssue[];
}

export interface AlignmentMove {
  entryId: string;
  program: string;
  version: number;
  year: number;
  code: string;
  fromTerm: number;
  toTerm: number;
  fromLecHours: number;
  toLecHours: number;
  fromLabHours: number;
  toLabHours: number;
}

export interface PrerequisiteConflict {
  program: string;
  version: number;
  year: number;
  courseCode: string;
  courseTerm: number;
  prerequisiteCode: string;
  prerequisiteTerm: number;
}

export interface AlignmentReport {
  moves: AlignmentMove[];
  conflicts: PrerequisiteConflict[];
}

export interface Curriculum {
  entries: CurriculumEntry[];
  codes: Set<string>;
  titleByCode: Map<string, string>;
  dependentsByCode: Map<string, number>;
  maxDependents: number;
  flaggedReferences: FlaggedReference[];
  departments: string[];
  rawDepartments: string[];
  report: HealthReport;
  alignment: AlignmentReport;
}

export class CsvFormatError extends Error {}

const CODE_LIKE = /^[A-Za-z]+[A-Za-z0-9-]*\d[A-Za-z0-9-]*$/;
const LAB_CODE = /^(.*\d)L(-\d+)?$/;
const OJT_TITLE = /ON[ -]THE[ -]JOB|\bOJT\b/i;

export function readRows(text: string): RawRow[] {
  const table = parseCsv(text);
  const header = (table[0] ?? []).map((h) => h.trim());
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length > 0) {
    throw new CsvFormatError(`The file is missing these columns: ${missing.join(", ")}.`);
  }
  const index = new Map(CSV_COLUMNS.map((c) => [c, header.indexOf(c)]));
  return table.slice(1).map((cells, i) => {
    const fields = {} as Record<CsvColumn, string>;
    for (const c of CSV_COLUMNS) fields[c] = cells[index.get(c)!] ?? "";
    return { line: i + 2, fields };
  });
}

export function periodsFor(hours: number, slotMinutes: number): number {
  return Math.max(1, Math.floor((hours * 60) / slotMinutes + 0.5 + 1e-9));
}

function toNumber(value: string): number {
  const n = Number.parseFloat(value.trim());
  return Number.isFinite(n) ? n : 0;
}

function toLevel(value: string): number | null {
  const n = Number.parseInt(value.trim(), 10);
  return Number.isFinite(n) ? n : null;
}

function collapseSpaces(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

interface ParsedReferences {
  codes: string[];
  notes: string[];
  spaceSeparated: boolean;
}

export function parseReferences(value: string): ParsedReferences {
  const codes: string[] = [];
  const notes: string[] = [];
  let spaceSeparated = false;
  for (const part of value.split(",")) {
    const p = collapseSpaces(part);
    if (!p) continue;
    const tokens = p.split(" ");
    if (tokens.every((t) => CODE_LIKE.test(t))) {
      codes.push(...tokens);
      if (tokens.length > 1) spaceSeparated = true;
    } else {
      notes.push(p);
    }
  }
  return { codes, notes, spaceSeparated };
}

function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(up + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

export function suggestCode(value: string, known: readonly string[]): string | null {
  const upper = value.toUpperCase();
  const caseMatch = known.find((k) => k.toUpperCase() === upper && k !== value);
  if (caseMatch) return caseMatch;
  const oneInserted = known.filter(
    (k) => k.length === value.length + 1 && [...k].some((_, i) => k.slice(0, i) + k.slice(i + 1) === value),
  );
  if (oneInserted.length > 0) return [...oneInserted].sort()[0]!;
  let best: string | null = null;
  let bestDistance = 3;
  for (const k of [...known].sort()) {
    const d = levenshtein(upper, k.toUpperCase());
    if (d < bestDistance) {
      best = k;
      bestDistance = d;
    }
  }
  return best;
}

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = values[0] ?? "";
  for (const [v, n] of counts) if (n > (counts.get(best) ?? 0)) best = v;
  return best;
}

function formatHours(h: string): string {
  return h.trim() === "" ? "blank" : String(toNumber(h));
}

export function cleanCurriculum(text: string, rules: CleaningRules = DEFAULT_CLEANING_RULES): Curriculum {
  const rows = readRows(text);
  const fix = (code: string) => rules.referenceFixes[code] ?? code;
  const codesAsWritten = [...new Set(rows.map((r) => r.fields.Code.trim()))];
  const knownAsWritten = new Set(codesAsWritten);

  const rowsByCode = new Map<string, RawRow[]>();
  for (const r of rows) {
    const code = r.fields.Code.trim();
    const list = rowsByCode.get(code) ?? [];
    list.push(r);
    rowsByCode.set(code, list);
  }

  const titleByCode = new Map<string, string>();
  for (const [code, list] of rowsByCode) {
    titleByCode.set(fix(code), mostCommon(list.map((r) => collapseSpaces(r.fields.Title))));
  }

  const entries: CurriculumEntry[] = rows.map((r) => {
    const f = r.fields;
    const rawCode = f.Code.trim();
    const isElectivePlaceholder = rawCode === "" || rawCode.toUpperCase() === "ELECTIVES";
    const code = isElectivePlaceholder ? `ELECTIVE-L${r.line}` : fix(rawCode);
    const lecHours = toNumber(f["Lec Hrs"]);
    const labHours = toNumber(f["Lab Hrs"]);
    const prereq = parseReferences(f.Prerequisites);
    const coreq = parseReferences(f["Co-requisites"]);
    const rawDepartment = f["Care Taker"];
    const department = (rules.departmentAliases[rawDepartment] ?? rawDepartment).trim();
    const title = isElectivePlaceholder
      ? `Professional Elective (${collapseSpaces(f.Title)})`
      : (titleByCode.get(code) ?? collapseSpaces(f.Title));
    let noClassroom: NoClassroomReason | null = null;
    if (lecHours + labHours === 0) noClassroom = "zero-hours";
    else if (OJT_TITLE.test(f.Title)) noClassroom = "ojt";
    else if (/DISSERTATION/i.test(f.Title)) noClassroom = "dissertation";
    return {
      id: `L${r.line}`,
      line: r.line,
      program: f.Program.trim(),
      version: toLevel(f["Curriculum Year"]) ?? 0,
      year: toLevel(f.Year),
      term: toLevel(f.Term),
      code,
      rawCode,
      title,
      rawTitle: f.Title,
      lecHours,
      labHours,
      units: toNumber(f["Credit Units"]),
      prerequisites: prereq.codes.map(fix),
      prerequisiteNotes: prereq.notes,
      corequisites: coreq.codes.map(fix),
      department,
      rawDepartment,
      owners: department.split("/").map((d) => d.trim()).filter(Boolean),
      isElectivePlaceholder,
      isElectivePool: !isElectivePlaceholder && (f.Year.trim() === "" || f.Term.trim() === ""),
      noClassroom,
    };
  });

  const codes = new Set(entries.map((e) => e.code));

  const flaggedReferences = flagReferences(rows, codesAsWritten, knownAsWritten, rules);

  const prerequisitesOf = new Map<string, Set<string>>();
  for (const e of entries) {
    const set = prerequisitesOf.get(e.code) ?? new Set<string>();
    for (const p of e.prerequisites) if (codes.has(p)) set.add(p);
    prerequisitesOf.set(e.code, set);
  }
  const directDependents = new Map<string, string[]>();
  for (const [code, prereqs] of prerequisitesOf) {
    for (const p of prereqs) {
      const list = directDependents.get(p) ?? [];
      list.push(code);
      directDependents.set(p, list);
    }
  }
  const dependentsByCode = new Map<string, number>();
  for (const code of codes) {
    const seen = new Set<string>();
    const stack = [...(directDependents.get(code) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(directDependents.get(next) ?? []));
    }
    seen.delete(code);
    dependentsByCode.set(code, seen.size);
  }
  const maxDependents = Math.max(0, ...dependentsByCode.values());

  const departments = [...new Set(entries.flatMap((e) => e.owners))].sort();
  const rawDepartments = [...new Set(rows.map((r) => r.fields["Care Taker"]))].sort();
  const aligned = alignToCurrentVersion(entries);

  return {
    entries: aligned.entries,
    alignment: aligned.alignment,
    codes,
    titleByCode,
    dependentsByCode,
    maxDependents,
    flaggedReferences,
    departments,
    rawDepartments,
    report: buildReport(rows, entries, rowsByCode, flaggedReferences, rules),
  };
}

const CURRENT_VERSION = 2026;

function alignToCurrentVersion(entries: CurriculumEntry[]): { entries: CurriculumEntry[]; alignment: AlignmentReport } {
  const courseKey = (e: CurriculumEntry) => `${e.program}|${e.year}|${e.code}`;
  const current = new Map(
    entries.filter((e) => e.version === CURRENT_VERSION && e.term !== null).map((e) => [courseKey(e), e]),
  );
  const moves: AlignmentMove[] = [];
  const aligned = entries.map((e) => {
    const match = e.version < CURRENT_VERSION ? current.get(courseKey(e)) : undefined;
    if (!match || match.term === null || e.year === null || e.term === null) return e;
    if (match.term !== e.term) {
      moves.push({
        entryId: e.id,
        program: e.program,
        version: e.version,
        year: e.year,
        code: e.code,
        fromTerm: e.term,
        toTerm: match.term,
        fromLecHours: e.lecHours,
        toLecHours: match.lecHours,
        fromLabHours: e.labHours,
        toLabHours: match.labHours,
      });
    }
    return { ...e, term: match.term, lecHours: match.lecHours, labHours: match.labHours };
  });

  const cohortKey = (e: { program: string; version: number; year: number | null }, code: string) =>
    `${e.program}|${e.version}|${e.year}|${code}`;
  // The 2026 version's own conflicts come from the file, not from alignment.
  const older = aligned.filter((e) => e.version < CURRENT_VERSION);
  const termOf = new Map(older.map((e) => [cohortKey(e, e.code), e.term]));
  const conflicts: PrerequisiteConflict[] = [];
  for (const e of older) {
    if (e.year === null || e.term === null) continue;
    for (const p of e.prerequisites) {
      const prerequisiteTerm = termOf.get(cohortKey(e, p));
      if (typeof prerequisiteTerm !== "number" || prerequisiteTerm < e.term) continue;
      conflicts.push({
        program: e.program,
        version: e.version,
        year: e.year,
        courseCode: e.code,
        courseTerm: e.term,
        prerequisiteCode: p,
        prerequisiteTerm,
      });
    }
  }
  return { entries: aligned, alignment: { moves, conflicts } };
}

function flagReferences(
  rows: RawRow[],
  codesAsWritten: string[],
  knownAsWritten: Set<string>,
  rules: CleaningRules,
): FlaggedReference[] {
  const flagged = new Map<string, FlaggedReference & { rowLines: Set<number> }>();
  const knownForSuggestions = codesAsWritten.filter((c) => c !== "" && c === c.toUpperCase());
  const flag = (value: string, kind: FlaggedReference["kind"], row: RawRow) => {
    const item = flagged.get(value) ?? {
      value,
      kind,
      rows: 0,
      usedBy: [],
      suggestion: suggestCode(value, knownForSuggestions),
      fixedTo: rules.referenceFixes[value] ?? null,
      rowLines: new Set<number>(),
    };
    if (!item.rowLines.has(row.line)) {
      item.rowLines.add(row.line);
      item.rows++;
      const label = `${row.fields.Program} ${row.fields["Curriculum Year"]} ${row.fields.Code.trim()}`;
      if (!item.usedBy.includes(label)) item.usedBy.push(label);
    }
    flagged.set(value, item);
  };
  for (const r of rows) {
    const code = r.fields.Code.trim();
    if (code !== "" && code !== code.toUpperCase() && code.toUpperCase() !== "ELECTIVES") {
      flag(code, "lowercase-code", r);
    }
    const refs = [
      ...parseReferences(r.fields.Prerequisites).codes,
      ...parseReferences(r.fields["Co-requisites"]).codes,
    ];
    for (const ref of refs) if (!knownAsWritten.has(ref)) flag(ref, "missing-code", r);
  }
  return [...flagged.values()]
    .map(({ rowLines: _rowLines, ...rest }) => rest)
    .sort((a, b) => a.value.localeCompare(b.value));
}

export function findLectureLabPairs(
  entries: readonly Pick<CurriculumEntry, "code" | "program" | "version" | "year" | "term" | "corequisites">[],
): LectureLabPair[] {
  const placed = new Set(entries.map((e) => `${e.program}|${e.version}|${e.year}|${e.term}|${e.code}`));
  const listed = new Set<string>();
  for (const e of entries) {
    for (const c of e.corequisites) {
      listed.add(`${e.code}|${c}`);
      listed.add(`${c}|${e.code}`);
    }
  }
  const pairs = new Map<string, LectureLabPair>();
  for (const e of entries) {
    const m = LAB_CODE.exec(e.code);
    if (!m) continue;
    const lectureCode = m[1]! + (m[2] ?? "");
    if (!placed.has(`${e.program}|${e.version}|${e.year}|${e.term}|${lectureCode}`)) continue;
    pairs.set(`${lectureCode}|${e.code}`, {
      lectureCode,
      labCode: e.code,
      inCorequisites: listed.has(`${lectureCode}|${e.code}`),
    });
  }
  return [...pairs.values()].sort((a, b) => a.lectureCode.localeCompare(b.lectureCode));
}

function buildReport(
  rows: RawRow[],
  entries: CurriculumEntry[],
  rowsByCode: Map<string, RawRow[]>,
  flaggedReferences: FlaggedReference[],
  rules: CleaningRules,
): HealthReport {
  const programCounts = new Map<string, number>();
  for (const e of entries) programCounts.set(e.program, (programCounts.get(e.program) ?? 0) + 1);

  const kinds = { lectureOnly: 0, labOnly: 0, both: 0, zeroHours: 0 };
  for (const e of entries) {
    if (e.lecHours > 0 && e.labHours > 0) kinds.both++;
    else if (e.lecHours > 0) kinds.lectureOnly++;
    else if (e.labHours > 0) kinds.labOnly++;
    else kinds.zeroHours++;
  }

  const programsByCode = new Map<string, Set<string>>();
  for (const r of rows) {
    const set = programsByCode.get(r.fields.Code.trim()) ?? new Set<string>();
    set.add(r.fields.Program.trim());
    programsByCode.set(r.fields.Code.trim(), set);
  }
  const sharedByAllBsPrograms = [...programsByCode.values()].filter((s) =>
    BS_PROGRAMS.every((p) => s.has(p)),
  ).length;

  const pairsAsWritten = findLectureLabPairs(
    rows.map((r) => ({
      code: r.fields.Code.trim(),
      program: r.fields.Program.trim(),
      version: toLevel(r.fields["Curriculum Year"]) ?? 0,
      year: toLevel(r.fields.Year),
      term: toLevel(r.fields.Term),
      corequisites: parseReferences(r.fields["Co-requisites"]).codes,
    })),
  );
  const pairs = findLectureLabPairs(entries);

  const issues: HealthIssue[] = [];
  const add = (issue: HealthIssue) => issues.push(issue);

  const pairedEmpty = rows.filter((r) => r.fields.Paired.trim() === "").length;
  const missingPairs = pairsAsWritten.filter((p) => !p.inCorequisites);
  add({
    id: "paired-empty",
    title: 'The "Paired" column is empty',
    count: pairedEmpty,
    unit: "rows",
    handling: `Pairs come from the co-requisite column and from code naming (PHY104 + PHY104L). This finds ${pairsAsWritten.length} lecture-lab pairs, ${missingPairs.length} of them missing from the co-requisite column.`,
    examples: missingPairs.map((p) => `${p.lectureCode} + ${p.labCode} (not in co-requisites)`),
  });

  const hoursDiffer: string[] = [];
  for (const [code, list] of rowsByCode) {
    const sigs = new Map<string, string[]>();
    for (const r of list) {
      const sig = `lec ${formatHours(r.fields["Lec Hrs"])} h, lab ${formatHours(r.fields["Lab Hrs"])} h, ${r.fields["Credit Units"].trim()} units`;
      sigs.set(sig, [...(sigs.get(sig) ?? []), r.fields["Curriculum Year"]]);
    }
    if (sigs.size > 1) {
      const parts = [...sigs].map(([sig, versions]) => `${sig} (${[...new Set(versions)].sort().join(", ")})`);
      hoursDiffer.push(`${code || "(blank code)"}: ${parts.join(" vs ")}`);
    }
  }
  add({
    id: "hours-differ",
    title: "The same course code has different hours in different versions",
    count: hoursDiffer.length,
    unit: "codes",
    handling:
      "A 2023 to 2025 course that the 2026 version has in the same program and year level uses the 2026 hours and term. Other rows keep their own version's hours.",
    examples: hoursDiffer,
  });

  const variantRows = rows.filter((r) => Object.hasOwn(rules.departmentAliases, r.fields["Care Taker"]));
  const variantCounts = new Map<string, number>();
  for (const r of variantRows) variantCounts.set(r.fields["Care Taker"], (variantCounts.get(r.fields["Care Taker"]) ?? 0) + 1);
  add({
    id: "department-variants",
    title: "Department name variants",
    count: variantRows.length,
    unit: "rows",
    handling: "Mapped through the editable alias list below.",
    examples: [...variantCounts].map(
      ([v, n]) => `"${v || "(blank)"}" → ${rules.departmentAliases[v] || "(blank)"} (${n} rows)`,
    ),
  });

  const textPrereqRows = rows.filter((r) => parseReferences(r.fields.Prerequisites).notes.length > 0);
  add({
    id: "text-prerequisites",
    title: "Prerequisites written as text",
    count: textPrereqRows.length,
    unit: "rows",
    handling: "Kept as notes. They do not block scheduling.",
    examples: textPrereqRows.map(
      (r) => `${r.fields.Program} ${r.fields["Curriculum Year"]} ${r.fields.Code.trim() || "(blank)"}: "${parseReferences(r.fields.Prerequisites).notes.join("; ")}"`,
    ),
  });

  const missing = flaggedReferences.filter((f) => f.kind === "missing-code");
  add({
    id: "dangling-references",
    title: "References to codes that don't exist",
    count: missing.reduce((n, f) => n + f.rows, 0),
    unit: "rows",
    handling: "Flagged for you to fix, with a suggested match (see Bad references below).",
    examples: missing.map(
      (f) => `${f.value} in ${f.rows} row${f.rows === 1 ? "" : "s"}${f.suggestion ? `, probably ${f.suggestion}` : ""}${f.fixedTo ? ` (fixed to ${f.fixedTo})` : ""}`,
    ),
  });

  const lowercase = flaggedReferences.filter((f) => f.kind === "lowercase-code");
  add({
    id: "lowercase-code",
    title: "Course codes with lowercase letters",
    count: lowercase.reduce((n, f) => n + f.rows, 0),
    unit: "rows",
    handling: "Flagged with the uppercase match. Until you accept it, the code stays separate and does not pair with its lecture.",
    examples: lowercase.map((f) => `${f.value} (${f.usedBy.join(", ")})${f.suggestion ? `, probably ${f.suggestion}` : ""}`),
  });

  const placeholders = entries.filter((e) => e.isElectivePlaceholder);
  add({
    id: "elective-placeholders",
    title: 'Elective placeholders with a blank code or the code "ELECTIVES"',
    count: placeholders.length,
    unit: "rows",
    handling: 'Each placeholder becomes a generic "Professional Elective" slot. You can swap in specific electives.',
    examples: placeholders.map((e) => `${e.program} ${e.version} Y${e.year} T${e.term}: "${collapseSpaces(e.rawTitle)}" (code "${e.rawCode}")`),
  });

  const pool = entries.filter((e) => e.isElectivePool);
  add({
    id: "elective-pool",
    title: "Elective-pool rows with no year or term",
    count: pool.length,
    unit: "rows",
    handling: "Not scheduled on their own. Offered as choices for the elective placeholders.",
    examples: pool.map((e) => `${e.program} ${e.version} ${e.code} ${e.title}`),
  });

  const noRoom = entries.filter((e) => e.noClassroom === "ojt" || e.noClassroom === "dissertation");
  add({
    id: "no-classroom",
    title: "On-the-job training and dissertation rows",
    count: noRoom.length,
    unit: "rows",
    handling: "Treated as no-classroom courses and left off the timetable.",
    examples: noRoom.map((e) => `${e.program} ${e.version} ${e.code} ${e.title} (lec ${e.lecHours} h, lab ${e.labHours} h)`),
  });

  const zero = entries.filter((e) => e.noClassroom === "zero-hours");
  add({
    id: "zero-hours",
    title: "Courses with no contact hours (exit exams, qualifying exams, research mentoring)",
    count: zero.length,
    unit: "rows",
    handling: "Left off the timetable.",
    examples: [...new Set(zero.map((e) => `${e.code} ${e.title}`))],
  });

  const PERIOD = 90;
  const offPeriod = (v: number) => v > 0 && Math.abs(periodsFor(v, PERIOD) * PERIOD - v * 60) > 1e-6;
  const offGrid = entries.filter((e) => !e.noClassroom && (offPeriod(e.lecHours) || offPeriod(e.labHours)));
  const offGridValues = new Map<number, number>();
  for (const e of offGrid) {
    for (const v of [e.lecHours, e.labHours]) if (offPeriod(v)) offGridValues.set(v, (offGridValues.get(v) ?? 0) + 1);
  }
  const roundingExample = (v: number, n: number) => {
    const periods = periodsFor(v, PERIOD);
    const change = periods * PERIOD - v * 60;
    return `${v} h → ${(periods * PERIOD) / 60} h (${periods} ${periods === 1 ? "period" : "periods"}), ${Math.round(Math.abs(change))} min ${change > 0 ? "more" : "less"} a week (${n} values)`;
  };
  add({
    id: "off-grid-hours",
    title: "Hours that are not whole 90-minute periods",
    count: offGrid.length,
    unit: "rows",
    handling: "Weekly hours are rounded to the nearest whole 90-minute period (an exact half rounds up), and the rounding is shown on the session.",
    examples: [...offGridValues].sort((a, b) => a[0] - b[0]).map(([v, n]) => roundingExample(v, n)),
  });

  const titleVariants: string[] = [];
  for (const [code, list] of rowsByCode) {
    const titles = [...new Set(list.map((r) => r.fields.Title.trim()))];
    if (titles.length > 1) titleVariants.push(`${code || "(blank code)"}: ${titles.map((t) => `"${t}"`).join(" / ")}`);
  }
  add({
    id: "title-variants",
    title: 'Spelling slips in titles ("GEOMTERY")',
    count: titleVariants.length,
    unit: "codes",
    handling: "The most common spelling is shown.",
    examples: titleVariants,
  });

  let strayValues = 0;
  const strayColumns = new Map<string, number>();
  for (const r of rows) {
    for (const c of CSV_COLUMNS) {
      const v = r.fields[c];
      if (v !== v.trim()) {
        strayValues++;
        strayColumns.set(c, (strayColumns.get(c) ?? 0) + 1);
      }
    }
  }
  add({
    id: "stray-spaces",
    title: "Stray spaces around values",
    count: strayValues,
    unit: "values",
    handling: "Extra spaces are removed.",
    examples: [...strayColumns].map(([c, n]) => `${c}: ${n} values`),
  });

  const blankLab = rows.filter((r) => r.fields["Lab Hrs"].trim() === "");
  add({
    id: "blank-lab-hours",
    title: "Blank lab hours",
    count: blankLab.length,
    unit: "rows",
    handling: "Read as 0 lab hours.",
    examples: blankLab.map((r) => `${r.fields.Program} ${r.fields["Curriculum Year"]} "${r.fields.Title.trim()}"`),
  });

  const spaceSeparated = rows.filter((r) => parseReferences(r.fields["Co-requisites"]).spaceSeparated);
  add({
    id: "space-separated-corequisites",
    title: "Co-requisites separated by a space instead of a comma",
    count: spaceSeparated.length,
    unit: "rows",
    handling: "Read as separate codes.",
    examples: spaceSeparated.map((r) => `${r.fields.Code.trim()}: "${r.fields["Co-requisites"].trim()}"`),
  });

  return {
    rows: rows.length,
    distinctCodes: rowsByCode.size,
    programs: [...programCounts].map(([program, n]) => ({ program, rows: n })).sort((a, b) => b.rows - a.rows),
    versions: [...new Set(entries.map((e) => e.version))].sort(),
    kinds,
    sharedByAllBsPrograms,
    pairs,
    pairsAsWritten: pairsAsWritten.length,
    issues,
  };
}
