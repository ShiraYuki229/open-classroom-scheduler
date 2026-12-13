import type { Session } from "../domain/sessions";
import { DAY_LONG_NAMES, formatClock, type Room } from "../domain/setup";
import type { Placement } from "../domain/validate";
import { sessionLabel } from "./PrioritiesScreen";
import type { GridItem } from "./WeekGrid";

export type View = "section" | "room";

export function placementTitle(s: Session, p: Placement, room: Room | undefined): string {
  const where = room ? room.name : s.getsRoom ? "no room" : `room assigned by ${s.department}`;
  return `${s.code} ${s.title}\n${s.sectionId} · ${sessionLabel(s)}\n${DAY_LONG_NAMES[p.day]} ${formatClock(p.start)}–${formatClock(p.start + s.minutes)}\n${where}`;
}

export function gridItems(
  placements: readonly Placement[],
  sessionById: ReadonlyMap<string, Session>,
  roomById: ReadonlyMap<string, Room>,
  view: View,
  selected: string | null = null,
): GridItem[] {
  return placements.flatMap((p) => {
    const s = sessionById.get(p.sessionId);
    if (!s) return [];
    const room = p.roomId ? roomById.get(p.roomId) : undefined;
    return [
      {
        id: s.id,
        day: p.day,
        start: p.start,
        minutes: s.minutes,
        className: `${s.kind}${s.getsRoom ? "" : " time-only"}`,
        title: placementTitle(s, p, room),
        lines: [
          s.code,
          view === "section" ? (room ? room.name : `room by ${s.department}`) : s.sectionId,
          `${formatClock(p.start)}–${formatClock(p.start + s.minutes)}`,
        ],
        pinned: p.pinned,
        selected: selected === s.id,
      },
    ];
  });
}
