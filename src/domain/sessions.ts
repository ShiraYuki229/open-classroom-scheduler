import {
  BS_PROGRAMS,
  findLectureLabPairs,
  GRADUATE_PROGRAMS,
  periodsFor,
  type Curriculum,
  type CurriculumEntry,
  type NoClassroomReason,
} from "./curriculum";
import { activeOffTermSections, programForDegree, type RegistrarFile } from "./registrar";
import {
  formatDuration,
  guessLabRoomType,
  labGroups,
  sectionPlan,
  versionFor,
  YEAR_LEVELS,
  type RoomType,
  type Setup,
} from "./setup";

/** Block sections carry one program's year level through its term; off-term sections come from the registrar file. */
export type SectionKind = "block" | "off-term";

export interface Section {
  id: string;
  kind: SectionKind;
  program: string;
  year: number;
  letter: string;
  version: number;
  students: number;
}

export type SessionKind = "lecture" | "lab";

export interface Session {
  id: string;
  sectionId: string;
  program: string;
  year: number;
  entryId: string;
  code: string;
  title: string;
  department: string;
  owners: string[];
  kind: SessionKind;
  meeting: number;
  meetings: number;
  minutes: number;
  weeklyHours: number;
  roundingNote: string | null;
  roomType: RoomType;
  roomTypeNote: string;
  getsRoom: boolean;
  unitId: string;
  partnerCode: string | null;
  coupledNote: string | null;
  students: number;
  /** Student groups that sit in this session; two sessions that share one may not overlap. */
  attendees: string[];
  instructorId: string | null;
}

export interface SkippedCourse {
  cohort: string;
  code: string;
  title: string;
  reason: string;
}

export interface TermPlan {
  term: number;
  sections: Section[];
  sessions: Session[];
  skipped: SkippedCourse[];
}

export interface TermInputs {
  curriculum: Curriculum;
  setup: Setup;
  includedPrograms: readonly string[];
  electiveChoices: Readonly<Record<string, string>>;
  registrar?: RegistrarFile | null;
}

const NO_CLASSROOM_REASON: Record<NoClassroomReason, string> = {
  "zero-hours": "no contact hours",
  ojt: "on-the-job training, no classroom",
  dissertation: "dissertation, no classroom",
};

const PROGRAM_ORDER: readonly string[] = [...BS_PROGRAMS, ...GRADUATE_PROGRAMS];

function sectionLetter(i: number): string {
  return i < 26 ? String.fromCharCode(65 + i) : `S${i + 1}`;
}

function resolveElective(entry: CurriculumEntry, curriculum: Curriculum, choices: Readonly<Record<string, string>>) {
  const chosen = entry.isElectivePlaceholder ? choices[entry.id] : undefined;
  if (!chosen) return entry;
  const pick =
    curriculum.entries.find((e) => e.code === chosen && e.program === entry.program && e.isElectivePool) ??
    curriculum.entries.find((e) => e.code === chosen);
  if (!pick) return entry;
  return { ...entry, code: pick.code, title: pick.title, department: pick.department, owners: pick.owners };
}

function roundingNote(hours: number, periods: number, slotMinutes: number): string | null {
  const total = periods * slotMinutes;
  if (Math.abs(total - hours * 60) < 1e-6) return null;
  const count = `${periods} ${periods === 1 ? "period" : "periods"}`;
  return `${hours} h a week rounded ${total > hours * 60 ? "up" : "down"} to ${formatDuration(total)} (${count})`;
}

interface CourseUnit {
  entry: CurriculumEntry;
  unitEntries: readonly CurriculumEntry[];
  partnerCode: string | null;
  coupledNote: string | null;
}

function sessionsFor(section: Section, { entry: e, unitEntries, partnerCode, coupledNote }: CourseUnit, setup: Setup): Session[] {
  const out: Session[] = [];
  // Each lab group attends its own labs, so a section's lab groups may meet at the same time; every group attends the lectures.
  const groups = labGroups(section.students, setup.labCap);
  const group = (g: number) => (groups === 1 ? section.id : `${section.id} group ${g}`);
  const base = {
    sectionId: section.id,
    program: section.program,
    year: section.year,
    entryId: e.id,
    code: e.code,
    title: e.title,
    department: e.department,
    owners: e.owners,
    getsRoom: e.owners.some((o) => setup.roomDepartments.includes(o)),
    unitId: `${section.id}|${unitEntries.map((u) => u.id).join("+")}`,
    partnerCode,
    coupledNote,
    students: section.students,
    attendees: Array.from({ length: groups }, (_, k) => group(k + 1)),
    instructorId: null,
  };
  const slot = setup.grid.slotMinutes;
  if (e.lecHours > 0) {
    const meetings = periodsFor(e.lecHours, slot);
    for (let m = 1; m <= meetings; m++) {
      out.push({
        ...base,
        id: `${section.id}|${e.id}|lec${m}`,
        kind: "lecture",
        meeting: m,
        meetings,
        minutes: slot,
        weeklyHours: e.lecHours,
        roundingNote: roundingNote(e.lecHours, meetings, slot),
        roomType: "lecture",
        roomTypeNote: "lecture",
      });
    }
  }
  if (e.labHours > 0) {
    const periods = periodsFor(e.labHours, slot);
    const override = setup.roomTypeOverrides[e.code];
    const guess = guessLabRoomType(e);
    for (let g = 1; g <= groups; g++) {
      out.push({
        ...base,
        id: `${section.id}|${e.id}|lab${g}`,
        kind: "lab",
        meeting: g,
        meetings: groups,
        minutes: periods * slot,
        weeklyHours: e.labHours,
        roundingNote: roundingNote(e.labHours, periods, slot),
        roomType: override ?? guess.type,
        roomTypeNote: override ? "set by you" : `guessed: ${guess.reason}`,
        students: Math.floor(section.students / groups) + (g <= section.students % groups ? 1 : 0),
        attendees: [group(g)],
      });
    }
  }
  return out;
}

/**
 * The curriculum row that gives an off-term course its hours. A row in the term being planned comes first,
 * then the section's own program, then the newest version. The course may belong to another term.
 */
function offTermEntry(code: string, degree: string, { curriculum, setup, includedPrograms }: TermInputs): CurriculumEntry | undefined {
  const home = programForDegree(degree);
  return curriculum.entries
    .filter((e) => e.code === code && e.year !== null && e.term !== null && includedPrograms.includes(e.program))
    .sort(
      (a, b) =>
        Number(b.term === setup.term) - Number(a.term === setup.term) ||
        Number(b.program === home) - Number(a.program === home) ||
        b.version - a.version ||
        a.line - b.line,
    )[0];
}

export function buildTerm(inputs: TermInputs): TermPlan {
  const { curriculum, setup, includedPrograms, electiveChoices } = inputs;
  const sections: Section[] = [];
  const sessions: Session[] = [];
  const skipped: SkippedCourse[] = [];
  const programs = [...includedPrograms].sort(
    (a, b) => (PROGRAM_ORDER.indexOf(a) + 1 || 99) - (PROGRAM_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b),
  );

  for (const program of programs) {
    for (const year of YEAR_LEVELS) {
      const version = versionFor(setup, program, year);
      const cohort = `${program} ${year} (${version})`;
      const rows = curriculum.entries
        .filter((e) => e.program === program && e.version === version && e.year === year && e.term === setup.term)
        .map((e) => resolveElective(e, curriculum, electiveChoices));
      const schedulable = rows.filter((e) => {
        if (e.noClassroom) {
          skipped.push({ cohort, code: e.code, title: e.title, reason: NO_CLASSROOM_REASON[e.noClassroom] });
          return false;
        }
        return true;
      });
      if (schedulable.length === 0) continue;

      const pairs = findLectureLabPairs(schedulable);
      const partnerOf = new Map<string, string>();
      for (const p of pairs) {
        partnerOf.set(p.lectureCode, p.labCode);
        partnerOf.set(p.labCode, p.lectureCode);
      }
      const byCode = new Map(schedulable.map((e) => [e.code, e]));
      const coupledNote = (e: CurriculumEntry): string | null => {
        const partner = partnerOf.get(e.code);
        if (partner) return `lecture-lab pair with ${partner}`;
        if (e.lecHours > 0 && e.labHours > 0) return "has its own lecture and lab";
        const coreqs = schedulable
          .filter((o) => o !== e && (e.corequisites.includes(o.code) || o.corequisites.includes(e.code)))
          .map((o) => o.code);
        return coreqs.length > 0 ? `co-requisite with ${coreqs.join(", ")}` : null;
      };

      const { count, students } = sectionPlan(setup, program, year);
      for (let s = 0; s < count; s++) {
        const letter = sectionLetter(s);
        const section: Section = { id: `${program} ${year}-${letter}`, kind: "block", program, year, letter, version, students };
        sections.push(section);
        for (const e of schedulable) {
          const partnerCode = partnerOf.get(e.code) ?? null;
          const partner = partnerCode ? byCode.get(partnerCode) : undefined;
          const unitEntries = partner ? [e, partner].sort((a, b) => a.line - b.line) : [e];
          sessions.push(...sessionsFor(section, { entry: e, unitEntries, partnerCode, coupledNote: coupledNote(e) }, setup));
        }
      }
    }
  }

  // Each off-term registrar section is its own one-course section. Its size is the enrollment, or the max
  // slots when enrollment is still 0.
  const offTermRows = (inputs.registrar ? activeOffTermSections(inputs.registrar) : [])
    .map((r) => ({ r, id: `${r.course} ${r.section}` }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const offTermIds = new Set<string>();
  for (const { r, id } of offTermRows) {
    if (offTermIds.has(id)) continue;
    offTermIds.add(id);
    const e = offTermEntry(r.course, r.degree, inputs);
    if (!e || e.noClassroom) {
      const reason = e?.noClassroom ? NO_CLASSROOM_REASON[e.noClassroom] : "not in the curriculum of the included programs";
      skipped.push({ cohort: id, code: r.course, title: e?.title ?? r.title, reason });
      continue;
    }
    const section: Section = {
      id,
      kind: "off-term",
      program: e.program,
      year: e.year!,
      letter: r.section,
      version: e.version,
      students: r.enrolled || r.maxSlots,
    };
    sections.push(section);
    const coupledNote = e.lecHours > 0 && e.labHours > 0 ? "has its own lecture and lab" : null;
    sessions.push(...sessionsFor(section, { entry: e, unitEntries: [e], partnerCode: null, coupledNote }, setup));
  }
  return { term: setup.term, sections, sessions, skipped };
}
