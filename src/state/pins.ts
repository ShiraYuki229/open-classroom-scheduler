import type { Pin } from "../domain/scheduler";
import type { Placement } from "../domain/validate";
import { scheduleInputKey, useStore, type SavedTimetable } from "./store";

const samePlace = (p: Placement, pin: Pin) =>
  p.day === pin.day && p.start === pin.start && (pin.roomId === null || pin.roomId === p.roomId);

export function usePins() {
  const { state, update, scheduleInput, inputKey } = useStore();
  const pins = state.timetable.pins;

  // A hand edit keeps a fresh timetable fresh; a stale one stays stale until regenerated.
  const refreshKey = (saved: SavedTimetable, nextPins: Record<string, Pin>) =>
    saved.inputKey === inputKey ? scheduleInputKey({ ...scheduleInput, pins: nextPins }) : saved.inputKey;

  const setPin = (sessionId: string, pin: Pin | null) =>
    update((s) => {
      const nextPins = { ...s.timetable.pins };
      if (pin) nextPins[sessionId] = pin;
      else delete nextPins[sessionId];
      let saved = s.timetable.saved;
      const placed = saved?.placements.find((p) => p.sessionId === sessionId);
      if (saved && placed && (!pin || samePlace(placed, pin))) {
        saved = {
          ...saved,
          inputKey: refreshKey(saved, nextPins),
          placements: saved.placements.map((p) => (p.sessionId === sessionId ? { ...p, pinned: pin !== null } : p)),
        };
      }
      return { ...s, timetable: { pins: nextPins, saved } };
    });

  const moveSession = (placement: Placement) =>
    update((s) => {
      const saved = s.timetable.saved;
      if (!saved) return s;
      const pin: Pin = { day: placement.day, start: placement.start, roomId: placement.roomId };
      const nextPins = { ...s.timetable.pins, [placement.sessionId]: pin };
      const moved = { ...placement, pinned: true };
      const exists = saved.placements.some((p) => p.sessionId === placement.sessionId);
      return {
        ...s,
        timetable: {
          pins: nextPins,
          saved: {
            ...saved,
            inputKey: refreshKey(saved, nextPins),
            placements: exists
              ? saved.placements.map((p) => (p.sessionId === placement.sessionId ? moved : p))
              : [...saved.placements, moved],
            unplaced: saved.unplaced.filter((u) => u.sessionId !== placement.sessionId),
          },
        },
      };
    });

  const clearPins = () =>
    update((s) => {
      const saved = s.timetable.saved;
      return {
        ...s,
        timetable: {
          pins: {},
          saved: saved && {
            ...saved,
            inputKey: refreshKey(saved, {}),
            placements: saved.placements.map((p) => (p.pinned ? { ...p, pinned: false } : p)),
          },
        },
      };
    });

  return { pins, setPin, moveSession, clearPins };
}
