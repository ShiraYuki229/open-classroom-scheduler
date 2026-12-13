import { useRef, useState } from "react";
import { BS_PROGRAMS, GRADUATE_PROGRAMS, type CurriculumEntry } from "../domain/curriculum";
import { activeOffTermSections, parseRegistrarXlsx, summarizeRegistrar } from "../domain/registrar";
import { activeAlignment } from "../domain/setup";
import { bytesToBase64, useStore, type DataSettings } from "../state/store";

export function DataScreen() {
  const { state, update, curriculum, csvError, csvName } = useStore();
  const { report } = curriculum;
  const fileInput = useRef<HTMLInputElement>(null);
  const setData = (recipe: (d: DataSettings) => DataSettings) => update((s) => ({ ...s, data: recipe(s.data) }));

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setData((d) => ({ ...d, csv: { name: file.name, text } }));
  };

  const programs = report.programs.map((p) => p.program);
  const totalIssueRows = report.issues.length;

  return (
    <div className="screen">
      <div className="screen-head">
        <div>
          <h2>Curriculum data</h2>
          <p>
            Each row is one course in one program's curriculum version, at a year level and term. The cleaning rules
            below turn it into the course list the scheduler uses.
          </p>
        </div>
        <div className="row">
          <span className="muted small">Source: {csvName}</span>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            hidden
            data-testid="csv-input"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
          <button className="btn" onClick={() => fileInput.current?.click()}>
            Load a CSV file…
          </button>
          {state.data.csv && (
            <button className="btn btn-ghost" onClick={() => setData((d) => ({ ...d, csv: null }))}>
              Use built-in file
            </button>
          )}
        </div>
      </div>

      {csvError && (
        <div className="notice notice-bad">
          Could not read {state.data.csv?.name}: {csvError} Showing the built-in file instead.
        </div>
      )}

      <div className="stats">
        <Stat value={report.rows} label="rows" />
        <Stat value={report.distinctCodes} label="distinct course codes" />
        <Stat value={report.programs.length} label="programs" />
        <Stat value={`${report.versions[0]}–${report.versions[report.versions.length - 1]}`} label="curriculum versions" />
        <Stat value={report.pairsAsWritten} label="lecture-lab pairs" />
        <Stat value={report.sharedByAllBsPrograms} label="courses in all 3 BS programs" />
      </div>

      <div className="grid-2">
        <div className="card">
          <div className="card-head">
            <h3>Programs to include</h3>
            <p>Graduate programs are off by default.</p>
          </div>
          <div className="row" style={{ gap: 18 }}>
            {programs.map((p) => {
              const rows = report.programs.find((x) => x.program === p)?.rows ?? 0;
              const checked = state.data.includedPrograms.includes(p);
              return (
                <label key={p} className="check">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      setData((d) => ({
                        ...d,
                        includedPrograms: checked
                          ? d.includedPrograms.filter((x) => x !== p)
                          : [...d.includedPrograms, p],
                      }))
                    }
                  />
                  <strong>{p}</strong>
                  <span className="muted small">
                    {rows} rows{(GRADUATE_PROGRAMS as readonly string[]).includes(p) ? " · graduate" : ""}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
        <div className="card">
          <div className="card-head">
            <h3>Course types</h3>
            <p>By contact hours, per row.</p>
          </div>
          <div className="row" style={{ gap: 18 }}>
            <span>
              <span className="badge badge-lecture">Lecture only</span> {report.kinds.lectureOnly}
            </span>
            <span>
              <span className="badge badge-lab">Lab only</span> {report.kinds.labOnly}
            </span>
            <span>
              <span className="badge badge-accent">Both</span> {report.kinds.both}
            </span>
            <span>
              <span className="badge">No contact hours</span> {report.kinds.zeroHours}
            </span>
          </div>
        </div>
      </div>

      <div className="card" data-testid="health-report">
        <div className="card-head">
          <h3>Health report</h3>
          <p>{totalIssueRows} kinds of data problem found. Each is handled automatically or flagged for you.</p>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Problem</th>
                <th className="num">Count</th>
                <th>How the app handles it</th>
              </tr>
            </thead>
            <tbody>
              {report.issues.map((issue) => (
                <tr key={issue.id} data-issue={issue.id}>
                  <td style={{ width: "34%" }}>
                    <strong>{issue.title}</strong>
                    {issue.examples.length > 0 && (
                      <details className="examples">
                        <summary>
                          Show {issue.examples.length} detail{issue.examples.length === 1 ? "" : "s"}
                        </summary>
                        <ul>
                          {issue.examples.map((ex, i) => (
                            <li key={i}>{ex}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </td>
                  <td className="num">
                    <span className="count-pill" data-testid={`count-${issue.id}`}>
                      {issue.count.toLocaleString()}
                    </span>
                    <div className="muted small">{issue.unit}</div>
                  </td>
                  <td>{issue.handling}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <AlignmentConflicts />

      <RegistrarCard />

      <div className="grid-2">
        <AliasEditor />
        <ReferenceFixes />
      </div>

      <ElectiveChoices />
    </div>
  );
}

function Stat({ value, label }: { value: number | string; label: string }) {
  return (
    <div className="stat">
      <div className="stat-value">{typeof value === "number" ? value.toLocaleString() : value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

function AlignmentConflicts() {
  const { state, curriculum } = useStore();
  const { moves, conflicts } = activeAlignment(curriculum.alignment, state.setup);

  return (
    <div className="card" data-testid="alignment-conflicts">
      <div className="card-head">
        <h3>Prerequisite conflicts from term alignment</h3>
        <p>
          A 2023 to 2025 course takes its 2026 term and hours when the 2026 version has it in the same program and year
          level. In the versions chosen on the Setup screen, {moves.length} course{moves.length === 1 ? "" : "s"} moved
          term.{" "}
          {conflicts.length === 0
            ? "No prerequisite ends up in the same term as its course or later."
            : `In ${conflicts.length} case${conflicts.length === 1 ? "" : "s"}, a prerequisite now comes in the same term as the course that needs it, or later. Fix these by hand in the curriculum file.`}
        </p>
      </div>
      {conflicts.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Program</th>
                <th>Year</th>
                <th>Course</th>
                <th>Needs prerequisite</th>
              </tr>
            </thead>
            <tbody>
              {conflicts.map((c) => (
                <tr
                  key={`${c.program}|${c.version}|${c.year}|${c.courseCode}|${c.prerequisiteCode}`}
                  data-testid="alignment-conflict"
                >
                  <td>
                    {c.program} <span className="muted small">{c.version} version</span>
                  </td>
                  <td>Year {c.year}</td>
                  <td>
                    <code>{c.courseCode}</code> Term {c.courseTerm}
                  </td>
                  <td>
                    <code>{c.prerequisiteCode}</code> Term {c.prerequisiteTerm}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RegistrarCard() {
  const { state, update, term, registrarFile, registrarError } = useStore();
  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const registrar = registrarFile;
  const stored = state.data.registrar;
  const setRegistrar = (next: DataSettings["registrar"]) => update((s) => ({ ...s, data: { ...s.data, registrar: next } }));

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      parseRegistrarXlsx(bytes, file.name);
      setRegistrar({ name: file.name, base64: bytesToBase64(bytes) });
      setError(null);
    } catch (e) {
      setError(`Could not read ${file.name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const summary = registrar ? summarizeRegistrar(registrar, state.setup.overflow) : null;
  const offTermIds = new Set(registrar ? activeOffTermSections(registrar).map((s) => `${s.course} ${s.section}`) : []);
  const added = term.sections.filter((s) => s.kind === "off-term").length;
  const notAdded = term.skipped.filter((s) => offTermIds.has(s.cohort));

  return (
    <div className="card" data-testid="registrar">
      <div className="card-head">
        <h3>Registrar sections</h3>
        <p>
          A registrar workbook (.xlsx). Off-term sections, whose section codes start
          with E, join the term when an included program's curriculum lists the course. A section's size is its
          enrollment, or its max slots when enrollment is 0.
        </p>
      </div>
      <div className="row">
        <input
          ref={fileInput}
          type="file"
          accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          hidden
          data-testid="registrar-input"
          onChange={(e) => {
            void onFile(e.target.files?.[0]);
            e.target.value = "";
          }}
        />
        <button className="btn" onClick={() => fileInput.current?.click()}>
          {stored ? "Load another registrar file…" : "Load a registrar file…"}
        </button>
        {stored && (
          <>
            <button className="btn btn-ghost" onClick={() => setRegistrar(null)}>
              Remove
            </button>
            <span className="muted small">
              {stored.name}
              {registrar?.asOf ? `, as of ${registrar.asOf}` : ""}
            </span>
          </>
        )}
      </div>
      {error && <div className="notice notice-bad">{error}</div>}
      {!error && registrarError && (
        <div className="notice notice-bad">Could not read {state.data.registrar?.name ?? "the registrar file"}: {registrarError}</div>
      )}
      {registrar?.heading && (
        <p className="muted small" data-testid="registrar-heading">
          {registrar.heading}
        </p>
      )}
      {summary && (
        <>
          <div className="stats" style={{ marginTop: 12 }}>
            <Stat value={summary.rows} label="section rows" />
            <Stat value={summary.abolished} label="abolished, skipped" />
            <Stat value={`${summary.meetingsOnPeriodGrid} of ${summary.meetings}`} label="meetings on the period grid" />
            <Stat value={summary.undergraduate} label="active undergraduate sections" />
            <Stat value={summary.offTerm} label="off-term sections" />
            <Stat value={summary.overSoftCap} label={`over the cap at ${Math.round(state.setup.overflow * 100)}% overflow`} />
          </div>
          <p className="small" data-testid="registrar-added">
            {added} of {summary.offTerm} off-term sections are in the Term {state.setup.term} plan.
            {notAdded.length > 0 && ` ${notAdded.length} are not:`}
          </p>
          {notAdded.length > 0 && (
            <ul className="small">
              {notAdded.map((s) => (
                <li key={s.cohort}>
                  {s.cohort}: {s.reason}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function AliasEditor() {
  const { state, update, curriculum } = useStore();
  const aliases = state.data.departmentAliases;
  const [newFrom, setNewFrom] = useState("");
  const setAliases = (next: Record<string, string>) =>
    update((s) => ({ ...s, data: { ...s.data, departmentAliases: next } }));
  const unmapped = curriculum.rawDepartments.filter((d) => !Object.hasOwn(aliases, d));

  return (
    <div className="card">
      <div className="card-head">
        <h3>Department aliases</h3>
        <p>The "Care Taker" spellings that mean the same department.</p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>As written in the file</th>
              <th>Read as</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {Object.entries(aliases).map(([from, to]) => (
              <tr key={from}>
                <td>
                  <code>{from === "" ? "(blank)" : `"${from}"`}</code>
                </td>
                <td>
                  <input
                    type="text"
                    value={to}
                    aria-label={`Alias for ${from || "blank"}`}
                    onChange={(e) => setAliases({ ...aliases, [from]: e.target.value })}
                  />
                </td>
                <td className="num">
                  <button
                    className="btn btn-small btn-ghost btn-danger"
                    onClick={() => {
                      const next = { ...aliases };
                      delete next[from];
                      setAliases(next);
                    }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        <select value={newFrom} onChange={(e) => setNewFrom(e.target.value)} aria-label="Department to alias">
          <option value="">Add an alias for…</option>
          {unmapped.map((d) => (
            <option key={d} value={d}>
              {d === "" ? "(blank)" : d}
            </option>
          ))}
        </select>
        <button
          className="btn btn-small"
          disabled={newFrom === ""}
          onClick={() => {
            setAliases({ ...aliases, [newFrom]: newFrom });
            setNewFrom("");
          }}
        >
          Add
        </button>
      </div>
    </div>
  );
}

function ReferenceFixes() {
  const { state, update, curriculum } = useStore();
  const fixes = state.data.referenceFixes;
  const setFixes = (next: Record<string, string>) =>
    update((s) => ({ ...s, data: { ...s.data, referenceFixes: next } }));

  return (
    <div className="card">
      <div className="card-head">
        <h3>Bad references</h3>
        <p>Codes that don't match any course. Accept the suggestion or type the right code.</p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Code</th>
              <th>Used by</th>
              <th>Fix</th>
            </tr>
          </thead>
          <tbody>
            {curriculum.flaggedReferences.map((f) => {
              const fixed = fixes[f.value];
              return (
                <tr key={f.value} data-reference={f.value}>
                  <td>
                    <code>{f.value}</code>
                    <div className="muted small">{f.kind === "lowercase-code" ? "lowercase code" : "no such course"}</div>
                  </td>
                  <td className="small">{f.usedBy.join(", ")}</td>
                  <td>
                    {fixed ? (
                      <div className="row">
                        <span className="badge badge-ok">→ {fixed}</span>
                        <button
                          className="btn btn-small btn-ghost"
                          onClick={() => {
                            const next = { ...fixes };
                            delete next[f.value];
                            setFixes(next);
                          }}
                        >
                          Undo
                        </button>
                      </div>
                    ) : (
                      <FixInput suggestion={f.suggestion} onApply={(code) => setFixes({ ...fixes, [f.value]: code })} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function FixInput({ suggestion, onApply }: { suggestion: string | null; onApply: (code: string) => void }) {
  const [value, setValue] = useState(suggestion ?? "");
  return (
    <div className="row">
      <input type="text" value={value} onChange={(e) => setValue(e.target.value)} style={{ width: 110 }} />
      <button className="btn btn-small" disabled={!value.trim()} onClick={() => onApply(value.trim())}>
        {value === suggestion ? "Use suggestion" : "Apply"}
      </button>
    </div>
  );
}

function ElectiveChoices() {
  const { state, update, curriculum } = useStore();
  const placeholders = curriculum.entries.filter((e) => e.isElectivePlaceholder);
  const pool = curriculum.entries.filter((e) => e.isElectivePool);
  const choices = state.data.electiveChoices;

  const optionsFor = (p: CurriculumEntry) => {
    const sameProgram = pool.filter((e) => e.program === p.program);
    const others = pool.filter((e) => e.program !== p.program && (BS_PROGRAMS as readonly string[]).includes(e.program));
    return { sameProgram, others };
  };

  return (
    <div className="card">
      <div className="card-head">
        <h3>Elective placeholders</h3>
        <p>
          Each placeholder is scheduled as a generic Professional Elective. Pick a specific elective to use its code and
          title; the hours stay those of the placeholder's own version.
        </p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Program</th>
              <th>Version</th>
              <th>Year · Term</th>
              <th>Placeholder</th>
              <th>Hours</th>
              <th>Scheduled as</th>
            </tr>
          </thead>
          <tbody>
            {placeholders.map((p) => {
              const { sameProgram, others } = optionsFor(p);
              return (
                <tr key={p.id}>
                  <td>{p.program}</td>
                  <td>{p.version}</td>
                  <td>
                    Y{p.year} · T{p.term}
                  </td>
                  <td>{p.rawTitle.trim()}</td>
                  <td>{p.lecHours} h</td>
                  <td>
                    <select
                      value={choices[p.id] ?? ""}
                      aria-label={`Elective for ${p.program} ${p.rawTitle}`}
                      onChange={(e) => {
                        const next = { ...choices };
                        if (e.target.value) next[p.id] = e.target.value;
                        else delete next[p.id];
                        update((s) => ({ ...s, data: { ...s.data, electiveChoices: next } }));
                      }}
                    >
                      <option value="">Professional Elective (generic)</option>
                      {sameProgram.length > 0 && (
                        <optgroup label={`${p.program} elective pool`}>
                          {sameProgram.map((e) => (
                            <option key={e.id} value={e.code}>
                              {e.code} {e.title}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      {others.length > 0 && (
                        <optgroup label="Other programs' pools">
                          {others.map((e) => (
                            <option key={e.id} value={e.code}>
                              {e.code} {e.title}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
