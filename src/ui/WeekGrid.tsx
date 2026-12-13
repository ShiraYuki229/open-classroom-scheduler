import type { CSSProperties, DragEvent, ReactNode } from "react";
import { DAY_LONG_NAMES, formatClock, gridSlots, periodBlocks, periodMarks, type Grid, type TimeBlock } from "../domain/setup";

export interface GridItem {
  id: string;
  day: number;
  start: number;
  minutes: number;
  className: string;
  title: string;
  lines: string[];
  pinned: boolean;
  selected: boolean;
}

export interface GhostBox {
  day: number;
  start: number;
  minutes: number;
  clash: boolean;
  label: string;
}

export interface WeekGridProps {
  grid: Grid;
  items: readonly GridItem[];
  blocked: readonly TimeBlock[];
  slotHeight?: number;
  testId?: string;
  onSelect?: (id: string) => void;
  draggable?: boolean;
  onDragStart?: (id: string, e: DragEvent<HTMLDivElement>) => void;
  onDragEnd?: () => void;
  onDragOverSlot?: (day: number, start: number, e: DragEvent<HTMLDivElement>) => void;
  onDropSlot?: (day: number, start: number, e: DragEvent<HTMLDivElement>) => void;
  ghost?: GhostBox | null;
  draggingId?: string | null;
  footer?: ReactNode;
}

/** Side-by-side lanes for items that overlap on one day, such as a section's lab groups meeting at once. */
function laneLayout(items: readonly GridItem[]): Map<string, { lane: number; lanes: number }> {
  const out = new Map<string, { lane: number; lanes: number }>();
  let cluster: { id: string; lane: number }[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;
  const flush = () => {
    for (const c of cluster) out.set(c.id, { lane: c.lane, lanes: laneEnds.length });
    cluster = [];
    laneEnds = [];
  };
  for (const it of [...items].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))) {
    if (it.start >= clusterEnd) flush();
    const free = laneEnds.findIndex((end) => end <= it.start);
    const lane = free < 0 ? laneEnds.length : free;
    laneEnds[lane] = it.start + it.minutes;
    cluster.push({ id: it.id, lane });
    clusterEnd = Math.max(clusterEnd, it.start + it.minutes);
  }
  flush();
  return out;
}

export function WeekGrid({
  grid,
  items,
  blocked,
  slotHeight = 66,
  testId,
  onSelect,
  draggable,
  onDragStart,
  onDragEnd,
  onDragOverSlot,
  onDropSlot,
  ghost,
  draggingId,
}: WeekGridProps) {
  const days = [...grid.days].sort((a, b) => a - b);
  const slots = gridSlots(grid);
  const height = slots * slotHeight;
  const y = (minute: number) => ((minute - grid.start) / grid.slotMinutes) * slotHeight;
  const marks = periodMarks(grid);
  const shaded = periodBlocks(grid, blocked);

  const slotFromEvent = (e: DragEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const slot = Math.floor((e.clientY - rect.top) / slotHeight);
    return grid.start + Math.max(0, Math.min(slots - 1, slot)) * grid.slotMinutes;
  };

  if (slots === 0) {
    return (
      <p className="muted" data-testid={testId}>
        No {grid.slotMinutes}-minute period fits between {formatClock(grid.start)} and {formatClock(grid.end)}.
      </p>
    );
  }

  return (
    <div
      className="tt-grid"
      data-testid={testId}
      style={{ "--days": days.length, "--slot-h": `${slotHeight}px` } as CSSProperties}
    >
      <div className="tt-corner" />
      {days.map((d) => (
        <div key={d} className="tt-dayhead">
          {DAY_LONG_NAMES[d]}
        </div>
      ))}
      <div className="tt-times" style={{ height }}>
        {marks.map((t) => (
          <span key={t} className="tt-time" style={{ top: y(t) }}>
            {formatClock(t)}
          </span>
        ))}
      </div>
      {days.map((d) => {
        const dayItems = items.filter((it) => it.day === d);
        const lanes = laneLayout(dayItems);
        return (
          <div
            key={d}
            className="tt-col"
            data-day={d}
            style={{ height }}
            onDragOver={onDragOverSlot ? (e) => onDragOverSlot(d, slotFromEvent(e), e) : undefined}
            onDrop={onDropSlot ? (e) => onDropSlot(d, slotFromEvent(e), e) : undefined}
          >
            {shaded
              .filter((b) => b.day === d)
              .map((b, k) => (
                <div key={k} className="tt-blocked" style={{ top: y(b.start), height: y(b.end) - y(b.start) }} />
              ))}
            {dayItems.map((it) => {
              const lane = lanes.get(it.id);
              const side =
                lane && lane.lanes > 1
                  ? { left: `calc(3px + ${lane.lane} * (100% - 6px) / ${lane.lanes})`, right: "auto", width: `calc((100% - 6px) / ${lane.lanes} - 2px)` }
                  : {};
              return (
                <div
                  key={it.id}
                  className={`tt-session ${it.className}${it.selected ? " selected" : ""}${draggingId === it.id ? " dragging" : ""}`}
                  style={{ top: y(it.start) + 1, height: (it.minutes / grid.slotMinutes) * slotHeight - 2, ...side }}
                  title={it.title}
                  data-session-id={it.id}
                  data-testid="tt-session"
                  draggable={draggable}
                  onDragStart={onDragStart ? (e) => onDragStart(it.id, e) : undefined}
                  onDragEnd={onDragEnd}
                  onClick={onSelect ? () => onSelect(it.id) : undefined}
                >
                  <strong>{it.lines[0]}</strong>
                  {it.lines.slice(1).map((l, k) => (
                    <span key={k} className="tt-line">
                      {l}
                    </span>
                  ))}
                  {it.pinned && (
                    <span className="pin" aria-label="pinned">
                      📌
                    </span>
                  )}
                </div>
              );
            })}
            {ghost && ghost.day === d && (
              <div
                className={`tt-ghost${ghost.clash ? " clash" : ""}`}
                data-testid="tt-ghost"
                style={{ top: y(ghost.start) + 1, height: (ghost.minutes / grid.slotMinutes) * slotHeight - 2 }}
              >
                {ghost.label}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
