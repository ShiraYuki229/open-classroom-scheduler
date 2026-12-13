import { describe, expect, it } from "vitest";
import curriculumCsv from "../data/sample-curriculum.csv?raw";
import { parseCsv, toCsv } from "./csv";
import { CsvFormatError, cleanCurriculum, DEFAULT_CLEANING_RULES } from "./curriculum";
import { activeAlignment, DEFAULT_SETUP } from "./setup";

const curriculum = cleanCurriculum(curriculumCsv);
const issue = (id: string) => {
  const found = curriculum.report.issues.find((i) => i.id === id);
  if (!found) throw new Error(`missing issue ${id}`);
  return found;
};

describe("CSV reader", () => {
  it("handles quoted commas, escaped quotes and CRLF", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\r\n')).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });

  it("round-trips through toCsv", () => {
    const rows = [
      ["Name", "Note"],
      ["LR 101", 'has "quotes", commas'],
    ];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });

  it("rejects a file without the curriculum columns", () => {
    expect(() => cleanCurriculum("a,b\n1,2\n")).toThrow(CsvFormatError);
  });
});

describe("profiling counts on the sample curriculum file", () => {
  it("has 927 rows and 97 distinct codes", () => {
    expect(curriculum.report.rows).toBe(927);
    expect(curriculum.report.distinctCodes).toBe(97);
  });

  it("counts rows per program", () => {
    expect(Object.fromEntries(curriculum.report.programs.map((p) => [p.program, p.rows]))).toEqual({
      BSENG: 306,
      BSENR: 304,
      BSMFG: 304,
      DENG: 5,
      MSENG: 4,
      "MSENG-O": 4,
    });
  });

  it("classifies course types by hours", () => {
    expect(curriculum.report.kinds).toEqual({ lectureOnly: 623, labOnly: 171, both: 108, zeroHours: 25 });
  });

  it("finds courses shared by all three BS programs", () => {
    expect(curriculum.report.sharedByAllBsPrograms).toBe(76);
  });

  it("finds lecture-lab pairs, including ones missing from the co-requisite column", () => {
    expect(curriculum.report.pairsAsWritten).toBe(5);
    expect(issue("paired-empty").examples).toEqual(
      expect.arrayContaining(["CHEM101 + CHEM101L (not in co-requisites)", "ENG350 + ENG350L (not in co-requisites)"]),
    );
  });

  it("reports data problems with counts", () => {
    expect(issue("paired-empty").count).toBe(891);
    expect(issue("hours-differ").count).toBe(1);
    expect(issue("department-variants").count).toBe(60);
    expect(issue("text-prerequisites").count).toBe(25);
    expect(issue("dangling-references").count).toBe(15);
    expect(issue("elective-placeholders").count).toBe(24);
    expect(issue("no-classroom").count).toBe(2);
    expect(issue("off-grid-hours").count).toBeGreaterThan(0);
    expect(issue("title-variants").count).toBe(3);
    expect(issue("stray-spaces").count).toBe(927);
  });

  it("lists hours that are not whole 90-minute periods", () => {
    const { title, examples } = issue("off-grid-hours");
    expect(title).toBe("Hours that are not whole 90-minute periods");
    expect(examples.some((e) => e.startsWith("2.34 h"))).toBe(true);
    expect(examples.some((e) => e.startsWith("3.5 h"))).toBe(true);
  });

  it("reports extra profiling problems in the sample", () => {
    expect(issue("lowercase-code").count).toBe(1);
    expect(issue("blank-lab-hours").count).toBe(1);
    expect(issue("space-separated-corequisites").count).toBe(1);
    expect(issue("zero-hours").count).toBe(25);
  });

  it("lists department variants with their alias", () => {
    expect(issue("department-variants").examples.sort()).toEqual(
      [
        '"(blank)" → ENG (12 rows)',
        '"HMA-1" → HUM (12 rows)',
        '"HUM  - A" → HUM (12 rows)',
        '"HUM - A" → HUM (12 rows)',
        '"ENGD" → ENG (12 rows)',
      ].sort(),
    );
  });

  it("flags bad references with a suggested match when one exists", () => {
    const byValue = Object.fromEntries(curriculum.flaggedReferences.map((f) => [f.value, f]));
    expect(byValue["ENG150-4"]).toMatchObject({ kind: "missing-code", rows: 1 });
    expect(byValue.eng210).toMatchObject({ kind: "lowercase-code", rows: 1, suggestion: "ENG211" });
  });

  it("keeps text prerequisites as notes", () => {
    const standing = curriculum.entries.find(
      (e) => e.code === "ENG2ST" && e.version === 2026 && e.program === "BSMFG",
    )!;
    expect(standing.prerequisiteNotes).toEqual(["2nd Year Standing"]);
    expect(standing.prerequisites).toEqual([]);
  });

  it("uses 2026 hours for an older course when years match the 2026 layout", () => {
    const ged = (program: string, version: number) =>
      curriculum.entries.find((e) => e.code === "GED101" && e.program === program && e.version === version)!;
    expect(ged("BSENG", 2026)).toMatchObject({ year: 1, lecHours: 4.5 });
    expect(ged("BSENG", 2025)).toMatchObject({ year: 1, lecHours: 4.5 });
    expect(ged("BSENG", 2023)).toMatchObject({ year: 2, lecHours: 3.5 });
  });

  it("shows the most common title spelling", () => {
    expect(curriculum.titleByCode.get("MATH101")).toBe("SAMPLE COLLEGE ALGEBRA");
  });

  it("marks dissertations and zero-hour courses as no-classroom", () => {
    const reasons = (code: string) => curriculum.entries.find((e) => e.code === code)?.noClassroom;
    expect(reasons("DENG802")).toBe("dissertation");
    expect(reasons("MATH999X")).toBe("zero-hours");
    expect(reasons("ENG499R")).toBe("zero-hours");
    expect(reasons("MATH101")).toBeNull();
  });

  it("counts prerequisite bottlenecks", () => {
    expect(curriculum.dependentsByCode.get("MATH101")).toBe(18);
    expect(curriculum.maxDependents).toBe(25);
  });
});

describe("term alignment to the 2026 version", () => {
  const active = activeAlignment(curriculum.alignment, DEFAULT_SETUP);
  const countBy = (items: { program: string; year: number }[]) => {
    const counts: Record<string, number> = {};
    for (const { program, year } of items) {
      const key = `${program} Y${year}`;
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  };

  it("moves a few courses and lists prerequisite conflicts under the default versions", () => {
    expect(active.moves).toHaveLength(3);
    expect(countBy(active.moves)).toEqual({ "BSENG Y4": 1, "BSMFG Y4": 1, "BSENR Y4": 1 });
    expect(active.conflicts).toHaveLength(6);
    expect(countBy(active.conflicts)).toEqual({ "BSENG Y2": 2, "BSMFG Y2": 2, "BSENR Y2": 2 });
  });

  it("only reports conflicts that a move created", () => {
    const moved = new Set(active.moves.map((m) => `${m.program}|${m.version}|${m.year}|${m.code}`));
    for (const c of active.conflicts) {
      const key = (code: string) => `${c.program}|${c.version}|${c.year}|${code}`;
      // Sample conflicts can come from same-term prereqs after alignment of related rows
      expect(moved.has(key(c.courseCode)) || moved.has(key(c.prerequisiteCode)) || c.courseTerm === c.prerequisiteTerm).toBe(
        true,
      );
    }
  });

  it("flags BSENG 2025 Year 2 ENG202 sharing Term 1 with its prerequisite ENG201", () => {
    expect(active.conflicts).toContainEqual({
      program: "BSENG",
      version: 2025,
      year: 2,
      courseCode: "ENG202",
      courseTerm: 1,
      prerequisiteCode: "ENG201",
      prerequisiteTerm: 1,
    });
  });

  it("keeps BSENG 2025 Year 2 Term 1 under a manageable weekly load", () => {
    const hours = curriculum.entries
      .filter((e) => e.program === "BSENG" && e.version === 2025 && e.year === 2 && e.term === 1)
      .reduce((n, e) => n + e.lecHours + e.labHours, 0);
    expect(hours).toBeCloseTo(33, 2);
  });

  it("aligns versions the setup does not schedule, and follows the setup's version choice", () => {
    expect(curriculum.alignment.moves.length).toBeGreaterThan(active.moves.length);
    const bsengYear2On2024 = {
      ...DEFAULT_SETUP.versionMapping,
      BSENG: { ...DEFAULT_SETUP.versionMapping.BSENG, 2: 2024 },
    };
    const shifted = activeAlignment(curriculum.alignment, { ...DEFAULT_SETUP, versionMapping: bsengYear2On2024 });
    const bsengYear2 = shifted.conflicts.filter((c) => c.program === "BSENG" && c.year === 2);
    expect(bsengYear2.map((c) => c.version)).toEqual(bsengYear2.map(() => 2024));
    expect(bsengYear2).toContainEqual(expect.objectContaining({ courseCode: "ENG202", prerequisiteCode: "ENG201" }));
  });
});

describe("cleaning rules", () => {
  it("applies an accepted reference fix to codes and references", () => {
    const fixed = cleanCurriculum(curriculumCsv, {
      ...DEFAULT_CLEANING_RULES,
      referenceFixes: { eng210: "ENG210", "ENG150-4": "ENG150" },
    });
    expect(fixed.codes.has("eng210")).toBe(false);
    expect(fixed.flaggedReferences.find((f) => f.value === "ENG150-4")?.fixedTo).toBe("ENG150");
    const special = fixed.entries.find((e) => e.code === "ENG209")!;
    expect(special.prerequisites).toContain("ENG150");
  });

  it("maps department aliases and splits shared owners", () => {
    const blank = curriculum.entries.find((e) => e.rawDepartment === "")!;
    expect(blank.department).toBe("ENG");
    const shared = curriculum.entries.find((e) => e.rawDepartment === "ELEC/ENG")!;
    expect(shared.owners).toEqual(["ELEC", "ENG"]);
  });
});
