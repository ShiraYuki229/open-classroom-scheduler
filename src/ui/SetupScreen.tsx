import { useMemo, useRef, useState } from "react";
import { GRADUATE_PROGRAMS } from "../domain/curriculum";
import {
  DAY_NAMES,
  dayEndChoices,
  dayStartChoices,
  DEFAULT_SETUP,
  formatBlocks,
  formatClock,
  gridSlots,
  guessLabRoomType,
  parseBlocks,
  ROOM_TYPES,
  roomIdFor,
  roomsFromCsv,
  roomsToCsv,
  roomTypeLabel,
  sectionPlan,
  snapDayEnd,
  YEAR_LEVELS,
  type Room,
  type RoomType,
  type Setup,
  type TimeBlock,
} from "../domain/setup";
import { useStore } from "../state/store";
import { downloadCsv } from "./download";

function useSetup() {
  const { state, update } = useStore();
  const setSetup = (recipe: (s: Setup) => Setup) => update((st) => ({ ...st, setup: recipe(st.setup) }));
  return { setup: state.setup, setSetup };
}

export function SetupScreen() {
  const { term } = useStore();
  const { setup } = useSetup();
  return (
    <div className="screen">
      <div className="screen-head">
        <div>
          <h2>Setup</h2>
          <p>
            What the curriculum file doesn't say: the term, which version each year level follows, how many sections,
            the rooms, and the weekly time grid. Everything here is saved in this browser.
          </p>
        </div>
        <div className="row">
          <span className="badge badge-accent">
            Term {setup.term}, AY {setup.academicYear}
          </span>
          <span className="badge">
            {term.sections.length} sections · {term.sessions.length} sessions
          </span>
        </div>
      </div>
      <div className="grid-2">
        <TermCard />
        <GridCard />
      </div>
      <CohortsCard />
      <RoomsCard />
      <div className="grid-2">
        <LabTypesCard />
        <DepartmentsCard />
      </div>
    </div>
  );
}

function TermCard() {
  const { setup, setSetup } = useSetup();
  return (
    <div className="card">
      <div className="card-head">
        <h3>Term</h3>
        <p>One term is scheduled at a time.</p>
      </div>
      <div className="row" style={{ gap: 16 }}>
        <label className="row">
          Term
          <select
            value={setup.term}
            aria-label="Term"
            onChange={(e) => setSetup((s) => ({ ...s, term: Number(e.target.value) }))}
          >
            {[1, 2, 3, 4].map((t) => (
              <option key={t} value={t}>
                Term {t}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          Academic year
          <input
            type="text"
            value={setup.academicYear}
            style={{ width: 100 }}
            onChange={(e) => setSetup((s) => ({ ...s, academicYear: e.target.value }))}
          />
        </label>
      </div>
      {setup.term === 4 && (
        <p className="muted small" style={{ marginTop: 10 }}>
          Only the 2026 version has a fourth term, so Term 4 includes Year 1 only under the default mapping.
        </p>
      )}
    </div>
  );
}

function GridCard() {
  const { setup, setSetup } = useSetup();
  const grid = setup.grid;
  const setGrid = (g: Partial<Setup["grid"]>) => setSetup((s) => ({ ...s, grid: { ...s.grid, ...g } }));
  return (
    <div className="card">
      <div className="card-head">
        <h3>Weekly time grid</h3>
        <p>Blocked times apply to every room and section.</p>
      </div>
      <div className="row" style={{ gap: 12, marginBottom: 10 }}>
        {DAY_NAMES.map((d, i) => (
          <label key={d} className="check">
            <input
              type="checkbox"
              checked={grid.days.includes(i)}
              onChange={() =>
                setGrid({
                  days: grid.days.includes(i) ? grid.days.filter((x) => x !== i) : [...grid.days, i].sort(),
                })
              }
            />
            {d}
          </label>
        ))}
      </div>
      <div className="row" style={{ gap: 12, marginBottom: 10 }}>
        <label className="row">
          From
          <select
            value={grid.start}
            aria-label="Day starts"
            onChange={(e) => {
              const start = Number(e.target.value);
              setGrid({ start, end: snapDayEnd(start, grid.end, grid.slotMinutes) });
            }}
          >
            {dayStartChoices(grid.slotMinutes).map((t) => (
              <option key={t} value={t}>
                {formatClock(t)}
              </option>
            ))}
          </select>
        </label>
        <label className="row">
          to
          <select value={grid.end} aria-label="Day ends" onChange={(e) => setGrid({ end: Number(e.target.value) })}>
            {dayEndChoices(grid.start, grid.slotMinutes).map((t) => (
              <option key={t} value={t}>
                {formatClock(t)}
              </option>
            ))}
          </select>
        </label>
        <span className="muted" data-testid="grid-periods">
          {gridSlots(grid)} {gridSlots(grid) === 1 ? "period" : "periods"} of {grid.slotMinutes} minutes
        </span>
      </div>
      <label className="row" style={{ alignItems: "flex-start" }}>
        <span style={{ paddingTop: 5 }}>Blocked</span>
        <BlocksInput
          value={grid.blocked}
          onCommit={(blocked) => setGrid({ blocked })}
          placeholder="None. Example: Wed 12:00-13:00; Fri 15:00-17:00"
          wide
        />
      </label>
    </div>
  );
}

function BlocksInput({
  value,
  onCommit,
  placeholder,
  wide,
}: {
  value: TimeBlock[];
  onCommit: (blocks: TimeBlock[]) => void;
  placeholder?: string;
  wide?: boolean;
}) {
  const formatted = formatBlocks(value);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div style={{ flex: wide ? 1 : undefined }}>
      <input
        type="text"
        value={draft ?? formatted}
        placeholder={placeholder}
        style={{ width: wide ? "100%" : 190 }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft === null) return;
          const { blocks, errors } = parseBlocks(draft);
          if (errors.length > 0) {
            setError(errors.join("; "));
            return;
          }
          setError(null);
          setDraft(null);
          onCommit(blocks);
        }}
      />
      {error && <div className="small" style={{ color: "var(--bad)" }}>{error}</div>}
    </div>
  );
}

function CohortsCard() {
  const { state, curriculum, term } = useStore();
  const { setup, setSetup } = useSetup();
  const programs = state.data.includedPrograms;

  const versionsByProgram = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const e of curriculum.entries) {
      const list = map.get(e.program) ?? [];
      if (!list.includes(e.version)) list.push(e.version);
      map.set(e.program, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  }, [curriculum]);

  const sessionsBySection = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of term.sessions) map.set(s.sectionId, (map.get(s.sectionId) ?? 0) + 1);
    return map;
  }, [term]);

  const setCohort = (program: string, year: number, patch: Partial<{ count: number; enrollment: number | null }>) =>
    setSetup((s) => {
      const current = s.sections[program]?.[String(year)] ?? { count: 1, enrollment: null };
      return {
        ...s,
        sections: { ...s.sections, [program]: { ...s.sections[program], [String(year)]: { ...current, ...patch } } },
      };
    });

  const setVersion = (program: string, year: number, version: number) =>
    setSetup((s) => ({
      ...s,
      versionMapping: { ...s.versionMapping, [program]: { ...s.versionMapping[program], [String(year)]: version } },
    }));

  return (
    <div className="card">
      <div className="card-head">
        <h3>Versions and sections</h3>
        <div className="row">
          <label className="row small">
            Students per section
            <input
              type="number"
              min={1}
              value={setup.sectionSize}
              onChange={(e) => setSetup((s) => ({ ...s, sectionSize: Math.max(1, Number(e.target.value) || 1) }))}
            />
          </label>
          <label className="row small">
            Lecture cap
            <input
              type="number"
              min={1}
              value={setup.lectureCap}
              onChange={(e) => setSetup((s) => ({ ...s, lectureCap: Math.max(1, Number(e.target.value) || 1) }))}
            />
          </label>
          <label className="row small">
            Lab cap
            <input
              type="number"
              min={1}
              value={setup.labCap}
              onChange={(e) => setSetup((s) => ({ ...s, labCap: Math.max(1, Number(e.target.value) || 1) }))}
            />
          </label>
          <label className="row small">
            Overflow %
            <input
              type="number"
              min={0}
              value={Math.round(setup.overflow * 100)}
              aria-label="Overflow percent"
              onChange={(e) => setSetup((s) => ({ ...s, overflow: Math.max(0, Number(e.target.value) || 0) / 100 }))}
            />
          </label>
        </div>
      </div>
      <p className="muted small" style={{ marginTop: 0 }}>
        With enrollment entered, a cohort gets enough sections to keep each at or under the lecture cap plus the overflow
        allowance. Each section's labs split into groups of at most the lab cap.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Program</th>
              <th>Year</th>
              <th>Follows version</th>
              <th className="num">Sections</th>
              <th className="num">Enrollment</th>
              <th>Sections this term</th>
            </tr>
          </thead>
          <tbody>
            {programs.flatMap((program) =>
              YEAR_LEVELS.filter(
                (y) =>
                  !(GRADUATE_PROGRAMS as readonly string[]).includes(program) ||
                  curriculum.entries.some((e) => e.program === program && e.year === y),
              ).map((year) => {
                const cohort = setup.sections[program]?.[String(year)] ?? { count: 1, enrollment: null };
                const plan = sectionPlan(setup, program, year);
                const sectionIds = term.sections.filter((s) => s.kind === "block" && s.program === program && s.year === year);
                const version = setup.versionMapping[program]?.[String(year)];
                return (
                  <tr key={`${program}-${year}`}>
                    <td>{program}</td>
                    <td>Year {year}</td>
                    <td>
                      <select
                        value={version}
                        aria-label={`${program} year ${year} version`}
                        onChange={(e) => setVersion(program, year, Number(e.target.value))}
                      >
                        {(versionsByProgram.get(program) ?? []).map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        min={0}
                        value={cohort.count}
                        disabled={cohort.enrollment !== null}
                        aria-label={`${program} year ${year} sections`}
                        onChange={(e) => setCohort(program, year, { count: Math.max(0, Number(e.target.value) || 0) })}
                      />
                    </td>
                    <td className="num">
                      <input
                        type="number"
                        min={0}
                        placeholder="—"
                        value={cohort.enrollment ?? ""}
                        aria-label={`${program} year ${year} enrollment`}
                        onChange={(e) =>
                          setCohort(program, year, { enrollment: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) })
                        }
                      />
                    </td>
                    <td>
                      {sectionIds.length === 0 ? (
                        <span className="muted small">No classroom courses in Term {setup.term}</span>
                      ) : (
                        <div className="row">
                          <span className="small muted">
                            {plan.count} × {plan.students} students
                          </span>
                          {sectionIds.map((s) => (
                            <span key={s.id} className="badge" data-testid={`section-count-${s.id}`}>
                              {s.id}: {sessionsBySection.get(s.id) ?? 0} sessions
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              }),
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function RoomsCard() {
  const { setup, setSetup } = useSetup();
  const fileInput = useRef<HTMLInputElement>(null);
  const [importMessage, setImportMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const rooms = setup.rooms;
  const setRooms = (next: Room[]) => setSetup((s) => ({ ...s, rooms: next }));
  const patchRoom = (id: string, patch: Partial<Room>) => setRooms(rooms.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const hasSample = rooms.some((r) => r.sample);

  const addRoom = () => {
    let n = rooms.length + 1;
    while (rooms.some((r) => r.id === roomIdFor(`Room ${n}`))) n++;
    setRooms([...rooms, { id: roomIdFor(`Room ${n}`), name: `Room ${n}`, type: "lecture", capacity: 40, building: "", blocked: [] }]);
  };

  const onImport = async (file: File | undefined) => {
    if (!file) return;
    const { rooms: imported, errors } = roomsFromCsv(await file.text());
    if (errors.length > 0) {
      setImportMessage({ ok: false, text: `Not imported. ${errors.join(" ")}` });
    } else {
      setRooms(imported);
      setImportMessage({ ok: true, text: `Imported ${imported.length} rooms from ${file.name}.` });
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  return (
    <div className="card" data-testid="rooms-card">
      <div className="card-head">
        <h3>Rooms</h3>
        <div className="row">
          <input ref={fileInput} type="file" accept=".csv,text/csv" hidden data-testid="rooms-import" onChange={(e) => void onImport(e.target.files?.[0])} />
          <button className="btn btn-small" onClick={addRoom}>
            Add room
          </button>
          <button className="btn btn-small" onClick={() => fileInput.current?.click()}>
            Import CSV…
          </button>
          <button className="btn btn-small" onClick={() => downloadCsv("rooms.csv", roomsToCsv(rooms))}>
            Export CSV
          </button>
          <button className="btn btn-small btn-ghost" onClick={() => setRooms(DEFAULT_SETUP.rooms)}>
            Reset to sample rooms
          </button>
        </div>
      </div>
      {hasSample && (
        <div className="notice notice-warn" style={{ marginBottom: 10 }}>
          Rooms marked <span className="badge badge-warn">sample</span> are a made-up set: 10 lecture rooms, 3 ENG
          engineering labs, 2 computer/drafting labs, and one physics, chemistry, and electrical lab. Replace them with
          the real room list (Import CSV takes Name, Type, Capacity, Building, Blocked times).
        </div>
      )}
      {importMessage && (
        <div className={`notice ${importMessage.ok ? "notice-ok" : "notice-bad"}`} style={{ marginBottom: 10 }}>
          {importMessage.text}
        </div>
      )}
      <div className="table-wrap">
        <table className="table" data-testid="rooms-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th className="num">Seats</th>
              <th>Building</th>
              <th>Blocked times</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rooms.map((r) => (
              <tr key={r.id} data-room={r.name}>
                <td>
                  <div className="row">
                    <input type="text" value={r.name} aria-label="Room name" style={{ width: 140 }} onChange={(e) => patchRoom(r.id, { name: e.target.value })} />
                    {r.sample && <span className="badge badge-warn">sample</span>}
                  </div>
                </td>
                <td>
                  <select value={r.type} aria-label="Room type" onChange={(e) => patchRoom(r.id, { type: e.target.value as RoomType })}>
                    {ROOM_TYPES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="num">
                  <input
                    type="number"
                    min={1}
                    value={r.capacity}
                    aria-label="Seats"
                    onChange={(e) => patchRoom(r.id, { capacity: Math.max(1, Number(e.target.value) || 1) })}
                  />
                </td>
                <td>
                  <input type="text" value={r.building} aria-label="Building" style={{ width: 140 }} onChange={(e) => patchRoom(r.id, { building: e.target.value })} />
                </td>
                <td>
                  <BlocksInput value={r.blocked} onCommit={(blocked) => patchRoom(r.id, { blocked })} placeholder="none" />
                </td>
                <td className="num">
                  <button className="btn btn-small btn-ghost btn-danger" onClick={() => setRooms(rooms.filter((x) => x.id !== r.id))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function LabTypesCard() {
  const { state, curriculum, term } = useStore();
  const { setup, setSetup } = useSetup();
  const [showAll, setShowAll] = useState(false);

  const courses = useMemo(() => {
    const termCodes = new Set(term.sessions.filter((s) => s.kind === "lab").map((s) => s.code));
    const byCode = new Map<string, { code: string; title: string; department: string; owners: string[] }>();
    for (const e of curriculum.entries) {
      if (e.labHours <= 0 || e.noClassroom || !state.data.includedPrograms.includes(e.program)) continue;
      if (!showAll && !termCodes.has(e.code)) continue;
      if (!byCode.has(e.code)) byCode.set(e.code, e);
    }
    return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [curriculum, term, showAll, state.data.includedPrograms]);

  const setOverride = (code: string, type: RoomType | "") =>
    setSetup((s) => {
      const next = { ...s.roomTypeOverrides };
      if (type) next[code] = type;
      else delete next[code];
      return { ...s, roomTypeOverrides: next };
    });

  return (
    <div className="card">
      <div className="card-head">
        <h3>Room type each lab course needs</h3>
        <label className="check small">
          <input type="checkbox" checked={showAll} onChange={() => setShowAll(!showAll)} />
          All lab courses, not just Term {setup.term}
        </label>
      </div>
      <p className="muted small" style={{ marginBottom: 10 }}>
        Guessed from the department and title. Review once; your answers are kept.
      </p>
      <div className="table-wrap" style={{ maxHeight: 420 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Course</th>
              <th>Guess</th>
              <th>Use</th>
            </tr>
          </thead>
          <tbody>
            {courses.map((c) => {
              const guess = guessLabRoomType(c);
              const override = setup.roomTypeOverrides[c.code];
              return (
                <tr key={c.code}>
                  <td>
                    <code>{c.code}</code> <span className="small">{c.title}</span>
                    <div className="muted small">{c.department}</div>
                  </td>
                  <td className="small">
                    {roomTypeLabel(guess.type)}
                    <div className="muted">{guess.reason}</div>
                  </td>
                  <td>
                    <select value={override ?? ""} aria-label={`Room type for ${c.code}`} onChange={(e) => setOverride(c.code, e.target.value as RoomType | "")}>
                      <option value="">Guess ({roomTypeLabel(guess.type)})</option>
                      {ROOM_TYPES.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.label}
                        </option>
                      ))}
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

function DepartmentsCard() {
  const { curriculum, term } = useStore();
  const { setup, setSetup } = useSetup();
  const sessionsByDept = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of term.sessions) for (const o of s.owners) map.set(o, (map.get(o) ?? 0) + 1);
    return map;
  }, [term]);
  const departments = [...curriculum.departments].sort(
    (a, b) => (sessionsByDept.get(b) ?? 0) - (sessionsByDept.get(a) ?? 0) || a.localeCompare(b),
  );

  return (
    <div className="card">
      <div className="card-head">
        <h3>Departments that get rooms</h3>
      </div>
      <p className="muted small" style={{ marginBottom: 10 }}>
        Courses owned by a checked department get a time and a room. The others get a time on the section's timetable,
        and the owning department assigns the room. Shared owners like "ELEC/ENG" count if either is checked.
      </p>
      <div style={{ columns: 3, columnGap: 18 }}>
        {departments.map((d) => (
          <label key={d} className="check" style={{ display: "flex", padding: "2px 0" }}>
            <input
              type="checkbox"
              checked={setup.roomDepartments.includes(d)}
              onChange={() =>
                setSetup((s) => ({
                  ...s,
                  roomDepartments: s.roomDepartments.includes(d) ? s.roomDepartments.filter((x) => x !== d) : [...s.roomDepartments, d],
                }))
              }
            />
            {d}
            <span className="muted small">{sessionsByDept.get(d) ?? 0}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
