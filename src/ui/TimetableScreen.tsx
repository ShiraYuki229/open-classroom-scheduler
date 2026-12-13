import { useMemo, useRef, useState, type DragEvent } from "react";
import { checkMove, type MoveCheck } from "../domain/moves";
import { explainScore } from "../domain/priority";
import { joinFixes } from "../domain/scheduler";
import type { Session } from "../domain/sessions";
import { DAY_LONG_NAMES, formatClock, formatDuration, roomTypeLabel, slotStarts, type Room } from "../domain/setup";
import type { Placement } from "../domain/validate";
import { usePins } from "../state/pins";
import { runScheduler } from "../state/schedulerClient";
import { useStore } from "../state/store";
import { sessionLabel } from "./PrioritiesScreen";
import { gridItems, type View } from "./timetableItems";
import { WeekGrid, type GhostBox } from "./WeekGrid";

const SLOT_HEIGHT = 66;

interface Drag {
  id: string;
  grabMinutes: number;
}

interface MoveMessage {
  ok: boolean;
  text: string;
}

export function TimetableScreen() {
  const { state, update, term, order, scheduleInput, inputKey } = useStore();
  const saved = state.timetable.saved;
  const rooms = state.setup.rooms;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("section");
  const [sectionId, setSectionId] = useState(term.sections[0]?.id ?? "");
  const [roomId, setRoomId] = useState(rooms[0]?.id ?? "");
  const [selected, setSelected] = useState<string | null>(null);
  const { pins, setPin, moveSession, clearPins } = usePins();
  const dragRef = useRef<Drag | null>(null);
  const lastCheck = useRef<{ key: string; check: MoveCheck | null; message: MoveMessage } | null>(null);
  const dropped = useRef(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [ghost, setGhost] = useState<GhostBox | null>(null);
  const [moveMessage, setMoveMessage] = useState<MoveMessage | null>(null);

  const sessionById = useMemo(() => new Map(term.sessions.map((s) => [s.id, s])), [term.sessions]);
  const roomById = useMemo(() => new Map(rooms.map((r) => [r.id, r])), [rooms]);
  const scoredById = useMemo(() => new Map(order.scored.map((s, k) => [s.session.id, { s, rank: k + 1 }])), [order.scored]);
  const placements = useMemo(
    () => (saved?.placements ?? []).filter((p) => sessionById.has(p.sessionId)),
    [saved, sessionById],
  );
  const unplaced = useMemo(
    () => (saved?.unplaced ?? []).filter((u) => sessionById.has(u.sessionId)),
    [saved, sessionById],
  );
  const stale = saved !== null && saved.inputKey !== inputKey;
  const currentSection = term.sections.some((s) => s.id === sectionId) ? sectionId : (term.sections[0]?.id ?? "");
  const currentRoom = roomById.has(roomId) ? roomId : (rooms[0]?.id ?? "");

  const generate = async () => {
    setBusy(true);
    setError(null);
    const key = inputKey;
    const t0 = performance.now();
    try {
      const result = await runScheduler(scheduleInput);
      const roundTripMs = performance.now() - t0;
      update((s) => ({
        ...s,
        timetable: {
          ...s.timetable,
          saved: { ...result, inputKey: key, term: s.setup.term, generatedAt: Date.now(), roundTripMs },
        },
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const grid = state.setup.grid;
  const slotLabel = (day: number, start: number, minutes: number) =>
    `${DAY_LONG_NAMES[day]} ${formatClock(start)}–${formatClock(start + minutes)}`;

  const evaluateDrop = (id: string, day: number, pointerStart: number) => {
    const s = sessionById.get(id)!;
    const last = slotStarts(grid, s.minutes).at(-1) ?? grid.start;
    const start = Math.max(grid.start, Math.min(pointerStart - (dragRef.current?.grabMinutes ?? 0), last));
    const key = `${id}|${day}|${start}|${view}|${view === "room" ? currentRoom : currentSection}`;
    if (lastCheck.current?.key === key) return { start, ...lastCheck.current };
    let check: MoveCheck | null = null;
    let message: MoveMessage;
    if (view === "section" && s.sectionId !== currentSection) {
      message = { ok: false, text: `${s.code} belongs to ${s.sectionId}. Open ${s.sectionId}'s grid to place it.` };
    } else {
      check = checkMove(term.sessions, rooms, grid, placements, id, {
        day,
        start,
        roomId: view === "room" ? currentRoom : undefined,
      });
      const room = check.placement.roomId ? roomById.get(check.placement.roomId) : undefined;
      message = check.ok
        ? { ok: true, text: `Free: ${slotLabel(day, start, s.minutes)}${room ? ` in ${room.name}` : ""}. Drop to move ${s.code} here.` }
        : { ok: false, text: `Clash at ${slotLabel(day, start, s.minutes)}: ${check.problems.join(" ")}` };
    }
    lastCheck.current = { key, check, message };
    return { start, key, check, message };
  };

  const onDragStart = (id: string, e: DragEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const onGrid = e.currentTarget.dataset.testid === "tt-session";
    const grabMinutes = onGrid ? Math.floor((e.clientY - rect.top) / SLOT_HEIGHT) * grid.slotMinutes : 0;
    e.dataTransfer.setData("text/plain", id);
    e.dataTransfer.effectAllowed = "move";
    dragRef.current = { id, grabMinutes };
    lastCheck.current = null;
    dropped.current = false;
    setTimeout(() => setDraggingId(id), 0);
  };

  const onDragOverSlot = (day: number, pointerStart: number, e: DragEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const s = sessionById.get(drag.id)!;
    const { start, check, message } = evaluateDrop(drag.id, day, pointerStart);
    if (check?.ok) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    }
    setGhost((g) =>
      g && g.day === day && g.start === start && g.clash === !check?.ok
        ? g
        : { day, start, minutes: s.minutes, clash: !check?.ok, label: check?.ok ? `${formatClock(start)}–${formatClock(start + s.minutes)}` : "Clash" },
    );
    setMoveMessage((m) => (m?.text === message.text ? m : message));
  };

  const onDropSlot = (day: number, pointerStart: number, e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const drag = dragRef.current;
    if (!drag) return;
    dropped.current = true;
    const s = sessionById.get(drag.id)!;
    const { start, check, message } = evaluateDrop(drag.id, day, pointerStart);
    if (check?.ok) {
      moveSession(check.placement);
      const room = check.placement.roomId ? roomById.get(check.placement.roomId) : undefined;
      setMoveMessage({
        ok: true,
        text: `Moved ${s.code} (${s.sectionId}) to ${slotLabel(day, start, s.minutes)}${room ? ` in ${room.name}` : ""} and pinned it, so regenerating keeps it there.`,
      });
      setSelected(drag.id);
    } else {
      setMoveMessage({ ok: false, text: `Move refused. ${message.text}` });
    }
  };

  const onDragEnd = () => {
    const last = lastCheck.current;
    if (!dropped.current && last && !last.check?.ok) setMoveMessage({ ok: false, text: `Move refused. ${last.message.text}` });
    else if (!dropped.current) setMoveMessage(null);
    dragRef.current = null;
    lastCheck.current = null;
    setDraggingId(null);
    setGhost(null);
  };

  const togglePin = (id: string) => {
    const p = placements.find((x) => x.sessionId === id);
    if (pins[id]) setPin(id, null);
    else if (p) setPin(id, { day: p.day, start: p.start, roomId: p.roomId });
  };

  const unplacedBySection = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of unplaced) {
      const s = sessionById.get(u.sessionId)!;
      m.set(s.sectionId, (m.get(s.sectionId) ?? 0) + 1);
    }
    return m;
  }, [unplaced, sessionById]);

  const shown = placements.filter((p) => {
    const s = sessionById.get(p.sessionId)!;
    return view === "section" ? s.sectionId === currentSection : p.roomId === currentRoom;
  });
  const items = gridItems(shown, sessionById, roomById, view, selected);
  const blocked =
    view === "room" ? [...state.setup.grid.blocked, ...(roomById.get(currentRoom)?.blocked ?? [])] : state.setup.grid.blocked;

  const list = view === "section" ? term.sections.map((s) => s.id) : rooms.map((r) => r.id);
  const current = view === "section" ? currentSection : currentRoom;
  const step = (delta: number) => {
    const k = list.indexOf(current);
    const next = list[(k + delta + list.length) % list.length];
    if (next === undefined) return;
    if (view === "section") setSectionId(next);
    else setRoomId(next);
  };

  const sectionMinutes = shown.reduce((n, p) => n + sessionById.get(p.sessionId)!.minutes, 0);
  const room = roomById.get(currentRoom);

  return (
    <div className="screen">
      <div className="screen-head">
        <div>
          <h2>Timetable</h2>
          <p>
            Generate places every session in priority order, then shows each section's week or each room's week. Sessions
            that could not be placed are listed with the reason and what would fix it.
          </p>
        </div>
        <span className="badge badge-accent">
          Term {state.setup.term} · {term.sessions.length} sessions
        </span>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
          <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
            <button className="btn btn-primary" onClick={generate} disabled={busy || term.sessions.length === 0}>
              {busy ? "Generating…" : saved ? "Regenerate timetable" : "Generate timetable"}
            </button>
            {saved && (
              <span className="small" data-testid="tt-status">
                Term {saved.term} · <strong data-testid="tt-placed">{placements.length}</strong> of{" "}
                {placements.length + unplaced.length} sessions placed ·{" "}
                <strong data-testid="tt-unplaced-count">{unplaced.length}</strong> unplaced · {saved.swaps}{" "}
                {saved.swaps === 1 ? "swap" : "swaps"} · scheduled in{" "}
                <strong data-testid="tt-elapsed">{Math.round(saved.elapsedMs)}</strong> ms
                <span className="muted">
                  {" "}
                  (generated {new Date(saved.generatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})
                </span>
              </span>
            )}
          </div>
          <div className="row" style={{ gap: 8 }}>
            <div className="seg" role="group" aria-label="View">
              <button aria-pressed={view === "section"} onClick={() => setView("section")}>
                By section
              </button>
              <button aria-pressed={view === "room"} onClick={() => setView("room")}>
                By room
              </button>
            </div>
            <button className="btn btn-small" onClick={() => step(-1)} aria-label="Previous">
              ‹
            </button>
            {view === "section" ? (
              <select aria-label="Section" value={currentSection} onChange={(e) => setSectionId(e.target.value)}>
                {term.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id}
                    {unplacedBySection.get(s.id) ? ` (${unplacedBySection.get(s.id)} unplaced)` : ""}
                  </option>
                ))}
              </select>
            ) : (
              <select aria-label="Room" value={currentRoom} onChange={(e) => setRoomId(e.target.value)}>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} · {roomTypeLabel(r.type)}
                  </option>
                ))}
              </select>
            )}
            <button className="btn btn-small" onClick={() => step(1)} aria-label="Next">
              ›
            </button>
          </div>
        </div>
        {saved && (
          <div className="row small muted" style={{ marginTop: 10, gap: 10, flexWrap: "wrap" }}>
            <span>
              Drag a session to move it; clashes show while you drag and clashing moves are refused. Moved sessions are
              pinned (📌) so regenerating keeps them.
            </span>
            {Object.keys(pins).length > 0 && (
              <button className="btn btn-small" onClick={clearPins} data-testid="clear-pins">
                Unpin all ({Object.keys(pins).length})
              </button>
            )}
          </div>
        )}
        {moveMessage && (
          <div
            className={`notice ${moveMessage.ok ? "notice-ok" : "notice-bad"} move-status`}
            data-testid="move-status"
            data-ok={moveMessage.ok}
          >
            {moveMessage.text}
          </div>
        )}
        {stale && (
          <div className="notice notice-warn" style={{ marginTop: 12 }} data-testid="tt-stale">
            {saved.term !== state.setup.term
              ? `This timetable is for Term ${saved.term}, but Setup is now on Term ${state.setup.term}. Regenerate to schedule Term ${state.setup.term}.`
              : "Your inputs changed after this timetable was generated (rooms, grid, weights, boosts, or pins). Regenerate to bring it up to date."}
          </div>
        )}
        {error && (
          <div className="notice notice-bad" style={{ marginTop: 12 }}>
            The scheduler failed: {error}
          </div>
        )}
      </div>

      {!saved ? (
        <div className="card">
          <p className="muted" style={{ margin: 0 }}>
            No timetable yet. Press <strong>Generate timetable</strong> to schedule Term {state.setup.term}.
          </p>
        </div>
      ) : (
        <div className="tt-layout">
          <div className="card" style={{ padding: 14 }}>
            <div className="row" style={{ justifyContent: "space-between", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
              <h3 style={{ margin: 0 }} data-testid="tt-heading">
                {view === "section" ? currentSection : room ? `${room.name}` : "No rooms"}
              </h3>
              <span className="small muted" data-testid="tt-summary">
                {view === "section"
                  ? `${shown.length} sessions · ${formatDuration(sectionMinutes)} a week${unplacedBySection.get(currentSection) ? ` · ${unplacedBySection.get(currentSection)} unplaced` : ""}`
                  : room
                    ? `${roomTypeLabel(room.type)} · ${room.capacity} seats · ${room.building} · ${shown.length} sessions, ${formatDuration(sectionMinutes)} booked`
                    : ""}
              </span>
            </div>
            <WeekGrid
              grid={grid}
              items={items}
              blocked={blocked}
              slotHeight={SLOT_HEIGHT}
              testId="tt-grid"
              onSelect={(id) => setSelected(id === selected ? null : id)}
              draggable
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDragOverSlot={onDragOverSlot}
              onDropSlot={onDropSlot}
              ghost={ghost}
              draggingId={draggingId}
            />
            <div className="legend" style={{ marginTop: 10 }}>
              <span>
                <span className="swatch" style={{ background: "var(--lecture-soft)", borderLeft: "4px solid var(--lecture)" }} />
                Lecture
              </span>
              <span>
                <span className="swatch" style={{ background: "var(--lab-soft)", borderLeft: "4px solid var(--lab)" }} />
                Lab
              </span>
              <span>
                <span className="swatch striped" />
                Time only: the owning department assigns the room
              </span>
              <span>
                <span className="swatch blocked" />
                Blocked
              </span>
              {view === "room" && <span className="muted">Rooms show only the sessions ENG assigns rooms for.</span>}
            </div>
          </div>
          <div className="side-panel">
            {selected && sessionById.has(selected) && (
              <SelectedCard
                session={sessionById.get(selected)!}
                placement={placements.find((p) => p.sessionId === selected)}
                room={roomById.get(placements.find((p) => p.sessionId === selected)?.roomId ?? "")}
                scored={scoredById.get(selected)}
                pinned={Boolean(pins[selected])}
                onTogglePin={() => togglePin(selected)}
                onClose={() => setSelected(null)}
              />
            )}
            <div className="card" data-testid="unplaced-card" style={{ margin: 0 }}>
              <div className="card-head">
                <h3>Unplaced ({unplaced.length})</h3>
              </div>
              {unplaced.length === 0 ? (
                <div className="notice notice-ok">Every session has a time{rooms.length ? ", and every ENG session has a room" : ""}.</div>
              ) : (
                <div style={{ maxHeight: 520, overflowY: "auto" }}>
                  {unplaced.map((u) => {
                    const s = sessionById.get(u.sessionId)!;
                    return (
                      <div
                        key={u.sessionId}
                        className="unplaced-item"
                        data-testid="unplaced-item"
                        data-session-id={s.id}
                        draggable
                        title="Drag onto the grid to place it by hand"
                        onDragStart={(e) => onDragStart(s.id, e)}
                        onDragEnd={onDragEnd}
                      >
                        <div className="row" style={{ justifyContent: "space-between", gap: 6 }}>
                          <strong>
                            {s.code} · {s.sectionId}
                          </strong>
                          <button
                            className="btn btn-small btn-ghost"
                            onClick={() => {
                              setView("section");
                              setSectionId(s.sectionId);
                            }}
                          >
                            Show section
                          </button>
                        </div>
                        <div className="muted small">
                          {sessionLabel(s)} · {s.getsRoom ? roomTypeLabel(s.roomType) : `room by ${s.department}`}
                        </div>
                        <div style={{ marginTop: 4 }} data-testid="unplaced-reason">
                          {u.reason} {joinFixes(u.fixes)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SelectedCard({
  session: s,
  placement: p,
  room,
  scored,
  pinned,
  onTogglePin,
  onClose,
}: {
  session: Session;
  placement: Placement | undefined;
  room: Room | undefined;
  scored: { s: ReturnType<typeof useStore>["order"]["scored"][number]; rank: number } | undefined;
  pinned: boolean;
  onTogglePin: () => void;
  onClose: () => void;
}) {
  return (
    <div className="card" style={{ margin: 0 }} data-testid="selected-card">
      <div className="card-head" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
        <div style={{ minWidth: 0 }}>
          <h3>{s.code}</h3>
          <p>{s.title}</p>
        </div>
        <button className="btn btn-small btn-ghost" onClick={onClose} aria-label="Close details">
          ✕
        </button>
      </div>
      <dl className="kv">
        <dt>Section</dt>
        <dd>{s.sectionId}</dd>
        <dt>Session</dt>
        <dd>{sessionLabel(s)}</dd>
        <dt>When</dt>
        <dd>{p ? `${DAY_LONG_NAMES[p.day]} ${formatClock(p.start)}–${formatClock(p.start + s.minutes)}` : "Unplaced"}</dd>
        <dt>Room</dt>
        <dd>{room ? `${room.name} (${roomTypeLabel(room.type)})` : s.getsRoom ? "None" : `Assigned by ${s.department}`}</dd>
        {scored && (
          <>
            <dt>Priority</dt>
            <dd>
              #{scored.rank} · {explainScore(scored.s)}
            </dd>
          </>
        )}
        {s.coupledNote && (
          <>
            <dt>Coupled</dt>
            <dd>{s.coupledNote}</dd>
          </>
        )}
      </dl>
      {(p || pinned) && (
        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button className={`btn btn-small${pinned ? "" : " btn-primary"}`} onClick={onTogglePin} data-testid="pin-toggle">
            {pinned ? "Unpin" : "📌 Pin here"}
          </button>
          <span className="muted small">
            {pinned ? "Regenerating keeps it at this time and room." : "Pin it to keep this time when you regenerate."}
          </span>
        </div>
      )}
    </div>
  );
}
