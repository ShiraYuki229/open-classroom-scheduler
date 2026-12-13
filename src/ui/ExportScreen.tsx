import { useMemo, useState } from "react";
import {
  fileSafe,
  roomTimetableCsv,
  sectionTimetableCsv,
  sessionKindLabel,
  unplacedCsv,
  type ExportData,
} from "../domain/export";
import { formatDuration, roomTypeLabel, type Grid, type TimeBlock } from "../domain/setup";
import { useStore } from "../state/store";
import { downloadCsv, downloadCsvZip } from "./download";
import { gridItems, type View } from "./timetableItems";
import { WeekGrid, type GridItem } from "./WeekGrid";

interface PrintPageData {
  key: string;
  title: string;
  subtitle: string;
  items: GridItem[];
  blocked: TimeBlock[];
  courses: { code: string; title: string; detail: string }[];
}

const ALL = "__all__";

export function ExportScreen() {
  const { state, term, inputKey } = useStore();
  const saved = state.timetable.saved;
  const rooms = state.setup.rooms;
  const grid = state.setup.grid;
  const [csvSection, setCsvSection] = useState(term.sections[0]?.id ?? "");
  const [csvRoom, setCsvRoom] = useState(rooms[0]?.id ?? "");
  const [printView, setPrintView] = useState<View>("section");
  const [printWhich, setPrintWhich] = useState(ALL);

  const sessionById = useMemo(() => new Map(term.sessions.map((s) => [s.id, s])), [term.sessions]);
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  const data: ExportData | null = useMemo(
    () =>
      saved && {
        sessions: term.sessions,
        sections: term.sections,
        rooms,
        placements: saved.placements.filter((p) => sessionById.has(p.sessionId)),
        unplaced: saved.unplaced.filter((u) => sessionById.has(u.sessionId)),
      },
    [saved, term, rooms, sessionById],
  );
  const stale = saved !== null && saved.inputKey !== inputKey;
  const prefix = `term${saved?.term ?? state.setup.term}`;
  const usedRooms = rooms.filter((r) => data?.placements.some((p) => p.roomId === r.id));

  const pages: PrintPageData[] = useMemo(() => {
    if (!data) return [];
    const heading = `Term ${saved?.term ?? state.setup.term} · AY ${state.setup.academicYear}`;
    if (printView === "section") {
      return term.sections
        .filter((sec) => printWhich === ALL || printWhich === sec.id)
        .map((sec) => {
          const shown = data.placements.filter((p) => sessionById.get(p.sessionId)?.sectionId === sec.id);
          const minutes = shown.reduce((n, p) => n + (sessionById.get(p.sessionId)?.minutes ?? 0), 0);
          const codes = new Map<string, { code: string; title: string; detail: string }>();
          for (const p of shown) {
            const s = sessionById.get(p.sessionId)!;
            const room = p.roomId ? roomById.get(p.roomId)?.name : undefined;
            const prev = codes.get(s.code);
            const part = `${sessionKindLabel(s).replace(/ \d of \d/, "")}${room ? ` in ${room}` : s.getsRoom ? "" : ` (room by ${s.department})`}`;
            codes.set(s.code, { code: s.code, title: s.title, detail: prev && !prev.detail.includes(part) ? `${prev.detail}; ${part}` : (prev?.detail ?? part) });
          }
          const unplacedHere = data.unplaced.filter((u) => sessionById.get(u.sessionId)?.sectionId === sec.id).length;
          return {
            key: sec.id,
            title: sec.id,
            subtitle: `${heading} · ${sec.students} students · ${shown.length} sessions, ${formatDuration(minutes)} a week${unplacedHere ? ` · ${unplacedHere} unplaced` : ""}`,
            items: gridItems(shown, sessionById, roomById, "section"),
            blocked: grid.blocked,
            courses: [...codes.values()].sort((a, b) => a.code.localeCompare(b.code)),
          };
        });
    }
    return usedRooms
      .filter((r) => printWhich === ALL || printWhich === r.id)
      .map((r) => {
        const shown = data.placements.filter((p) => p.roomId === r.id);
        const minutes = shown.reduce((n, p) => n + (sessionById.get(p.sessionId)?.minutes ?? 0), 0);
        const codes = new Map<string, { code: string; title: string; detail: string }>();
        for (const p of shown) {
          const s = sessionById.get(p.sessionId)!;
          const prev = codes.get(s.code);
          codes.set(s.code, { code: s.code, title: s.title, detail: prev ? `${prev.detail}, ${s.sectionId}` : s.sectionId });
        }
        return {
          key: r.id,
          title: r.name,
          subtitle: `${heading} · ${roomTypeLabel(r.type)} · ${r.capacity} seats · ${r.building} · ${formatDuration(minutes)} booked`,
          items: gridItems(shown, sessionById, roomById, "room"),
          blocked: [...grid.blocked, ...r.blocked],
          courses: [...codes.values()].sort((a, b) => a.code.localeCompare(b.code)),
        };
      });
  }, [data, printView, printWhich, term.sections, sessionById, roomById, grid.blocked, usedRooms, saved?.term, state.setup]);

  if (!saved || !data) {
    return (
      <div className="screen">
        <div className="screen-head">
          <div>
            <h2>Export</h2>
            <p>Download the timetable as spreadsheet files, or print weekly grids.</p>
          </div>
        </div>
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            No timetable yet. Generate one on the <a href="#timetable">Timetable</a> screen first.
          </p>
        </div>
      </div>
    );
  }

  const sectionFiles = () =>
    term.sections.map((sec) => ({ name: `${fileSafe(sec.id)}.csv`, csv: sectionTimetableCsv(data, [sec.id]) }));
  const roomFiles = () => usedRooms.map((r) => ({ name: `${fileSafe(r.name)}.csv`, csv: roomTimetableCsv(data, [r.id]) }));
  const printOptions =
    printView === "section" ? term.sections.map((s) => ({ id: s.id, label: s.id })) : usedRooms.map((r) => ({ id: r.id, label: r.name }));
  const whichValue = printWhich === ALL || printOptions.some((o) => o.id === printWhich) ? printWhich : ALL;

  return (
    <div className="screen">
      <div className="screen-head no-print">
        <div>
          <h2>Export</h2>
          <p>
            Download the timetable as spreadsheet files, or print weekly grids. Files are made in your browser; nothing is
            uploaded.
          </p>
        </div>
        <span className="badge badge-accent">
          Term {saved.term} · {data.placements.length} placed · {data.unplaced.length} unplaced
        </span>
      </div>

      {stale && (
        <div className="notice notice-warn no-print" data-testid="export-stale">
          Your inputs changed after this timetable was generated. These files show the timetable as generated; regenerate
          on the Timetable screen to include the changes.
        </div>
      )}

      <div className="card no-print">
        <div className="card-head">
          <h3>Spreadsheets (CSV)</h3>
          <p>UTF-8 with a byte-order mark, so Excel, Numbers, and Google Sheets show course titles correctly.</p>
        </div>
        <div className="export-grid">
          <div className="export-row">
            <strong>Sections</strong>
            <button className="btn" onClick={() => downloadCsv(`${prefix}-all-sections.csv`, sectionTimetableCsv(data))}>
              All sections, one file
            </button>
            <button className="btn" onClick={() => downloadCsvZip(`${prefix}-sections.zip`, sectionFiles())}>
              One file per section (.zip)
            </button>
            <span className="row" style={{ gap: 6 }}>
              <select aria-label="Section to export" value={csvSection} onChange={(e) => setCsvSection(e.target.value)}>
                {term.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id}
                  </option>
                ))}
              </select>
              <button
                className="btn"
                onClick={() => downloadCsv(`${prefix}-${fileSafe(csvSection)}.csv`, sectionTimetableCsv(data, [csvSection]))}
              >
                Download section
              </button>
            </span>
          </div>
          <div className="export-row">
            <strong>Rooms</strong>
            <button className="btn" onClick={() => downloadCsv(`${prefix}-all-rooms.csv`, roomTimetableCsv(data))}>
              All rooms, one file
            </button>
            <button className="btn" onClick={() => downloadCsvZip(`${prefix}-rooms.zip`, roomFiles())}>
              One file per room (.zip)
            </button>
            <span className="row" style={{ gap: 6 }}>
              <select aria-label="Room to export" value={csvRoom} onChange={(e) => setCsvRoom(e.target.value)}>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
              <button
                className="btn"
                onClick={() => downloadCsv(`${prefix}-${fileSafe(roomById.get(csvRoom)?.name ?? "room")}.csv`, roomTimetableCsv(data, [csvRoom]))}
              >
                Download room
              </button>
            </span>
          </div>
          <div className="export-row">
            <strong>Unplaced</strong>
            <button
              className="btn"
              disabled={data.unplaced.length === 0}
              onClick={() => downloadCsv(`${prefix}-unplaced.csv`, unplacedCsv(data))}
            >
              Unplaced sessions with reasons ({data.unplaced.length})
            </button>
          </div>
        </div>
      </div>

      <div className="card no-print">
        <div className="card-head">
          <h3>Printable weekly grids</h3>
          <p>One A4 landscape page per {printView === "section" ? "section" : "room"}. Choose "Save as PDF" in the print dialog for a file.</p>
        </div>
        <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
          <div className="seg" role="group" aria-label="Print view">
            <button aria-pressed={printView === "section"} onClick={() => setPrintView("section")}>
              Sections
            </button>
            <button aria-pressed={printView === "room"} onClick={() => setPrintView("room")}>
              Rooms
            </button>
          </div>
          <select aria-label="Pages to print" value={whichValue} onChange={(e) => setPrintWhich(e.target.value)}>
            <option value={ALL}>
              All {printView === "section" ? "sections" : "rooms in use"} ({printOptions.length} pages)
            </option>
            {printOptions.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
          <button className="btn btn-primary" onClick={() => window.print()} data-testid="print-button">
            Print {pages.length} {pages.length === 1 ? "page" : "pages"}…
          </button>
        </div>
        {pages[0] && (
          <div className="print-preview" data-testid="print-preview">
            <span className="muted small">Preview of the first page</span>
            <div className="paper">
              <PrintPage page={pages[0]} grid={grid} />
            </div>
          </div>
        )}
      </div>

      <div className="print-area" data-testid="print-area">
        {pages.map((page) => (
          <PrintPage key={page.key} page={page} grid={grid} />
        ))}
      </div>
    </div>
  );
}

function PrintPage({ page, grid }: { page: PrintPageData; grid: Grid }) {
  return (
    <div className="print-page" data-testid="print-page">
      <div className="print-head">
        <h2>{page.title}</h2>
        <span>{page.subtitle}</span>
      </div>
      <WeekGrid grid={grid} items={page.items} blocked={page.blocked} slotHeight={54} />
      <div className="print-courses">
        {page.courses.map((c) => (
          <span key={c.code}>
            <strong>{c.code}</strong> {c.title} <span className="muted">· {c.detail}</span>
          </span>
        ))}
      </div>
      <div className="print-foot">Classroom Scheduler · striped blocks get their room from the owning department</div>
    </div>
  );
}
