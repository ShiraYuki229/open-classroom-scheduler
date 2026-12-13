import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import builtInCsv from "../data/sample-curriculum.csv?raw";
import { BS_PROGRAMS, cleanCurriculum, DEFAULT_DEPARTMENT_ALIASES, type Curriculum } from "../domain/curriculum";
import { DEFAULT_WEIGHTS, prioritize, type PriorityOrder, type Weights } from "../domain/priority";
import { parseRegistrarXlsx, type RegistrarFile } from "../domain/registrar";
import type { Pin, ScheduleInput, ScheduleResult } from "../domain/scheduler";
import { buildTerm, type TermPlan } from "../domain/sessions";
import { DEFAULT_GRID, DEFAULT_SETUP, normalizeGrid, type Setup } from "../domain/setup";

export interface StoredRegistrar {
  name: string;
  base64: string;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function storedRegistrar(value: unknown): StoredRegistrar | null {
  if (typeof value !== "object" || value === null) return null;
  const name = "name" in value ? value.name : undefined;
  const base64 = "base64" in value ? value.base64 : undefined;
  if (typeof name !== "string" || typeof base64 !== "string" || name === "" || base64 === "") return null;
  return { name, base64 };
}

export interface DataSettings {
  csv: { name: string; text: string } | null;
  registrar: StoredRegistrar | null;
  departmentAliases: Record<string, string>;
  referenceFixes: Record<string, string>;
  includedPrograms: string[];
  electiveChoices: Record<string, string>;
}

export interface PrioritySettings {
  weights: Weights;
  boosts: Record<string, number>;
}

export interface SavedTimetable extends ScheduleResult {
  inputKey: string;
  term: number;
  generatedAt: number;
  roundTripMs: number;
}

export interface TimetableState {
  pins: Record<string, Pin>;
  saved: SavedTimetable | null;
}

export interface AppState {
  data: DataSettings;
  setup: Setup;
  priorities: PrioritySettings;
  timetable: TimetableState;
}

export const DEFAULT_STATE: AppState = {
  data: {
    csv: null,
    registrar: null,
    departmentAliases: DEFAULT_DEPARTMENT_ALIASES,
    referenceFixes: {},
    includedPrograms: [...BS_PROGRAMS],
    electiveChoices: {},
  },
  setup: DEFAULT_SETUP,
  priorities: { weights: DEFAULT_WEIGHTS, boosts: {} },
  timetable: { pins: {}, saved: null },
};

function hashString(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function scheduleInputKey(input: ScheduleInput): string {
  return hashString(
    JSON.stringify([
      input.sessions.map((s) => [s.id, s.minutes, s.roomType, s.getsRoom, s.students, s.attendees, s.instructorId]),
      input.units.map((u) => u.sessionIds),
      input.rooms,
      input.grid,
      input.pins,
    ]),
  );
}

const STORAGE_KEY = "open-classroom-scheduler:v1";

export function restoreState(raw: string | null): AppState {
  try {
    if (!raw) return DEFAULT_STATE;
    const saved = JSON.parse(raw) as Partial<AppState>;
    const merged = { ...DEFAULT_STATE } as Record<string, unknown>;
    for (const key of Object.keys(DEFAULT_STATE) as (keyof AppState)[]) {
      const value = saved[key];
      if (value !== undefined) merged[key] = { ...DEFAULT_STATE[key], ...value };
    }
    const state = merged as unknown as AppState;
    state.data.registrar = storedRegistrar(state.data.registrar);
    const grid = state.setup.grid.slotMinutes === undefined ? DEFAULT_GRID : normalizeGrid(state.setup.grid);
    if (grid.start === state.setup.grid.start && grid.end === state.setup.grid.end && grid.slotMinutes === state.setup.grid.slotMinutes) return state;
    return { ...state, setup: { ...state.setup, grid }, timetable: { ...state.timetable, saved: null } };
  } catch {
    return DEFAULT_STATE;
  }
}

function loadState(): AppState {
  return restoreState(localStorage.getItem(STORAGE_KEY));
}

interface CurriculumResult {
  curriculum: Curriculum | null;
  error: string | null;
}

interface StoreValue {
  state: AppState;
  update: (recipe: (s: AppState) => AppState) => void;
  reset: () => void;
  curriculum: Curriculum;
  csvError: string | null;
  csvName: string;
  registrarFile: RegistrarFile | null;
  registrarError: string | null;
  term: TermPlan;
  order: PriorityOrder;
  scheduleInput: ScheduleInput;
  inputKey: string;
}

const StoreContext = createContext<StoreValue | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(loadState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const saveTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }, 150);
    return () => window.clearTimeout(saveTimer.current);
  }, [state]);

  useEffect(() => {
    const flush = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(stateRef.current));
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, []);

  const update = useCallback((recipe: (s: AppState) => AppState) => setState(recipe), []);
  const reset = useCallback(() => setState(DEFAULT_STATE), []);

  const rules = useMemo(
    () => ({ departmentAliases: state.data.departmentAliases, referenceFixes: state.data.referenceFixes }),
    [state.data.departmentAliases, state.data.referenceFixes],
  );
  const builtIn = useMemo(() => cleanCurriculum(builtInCsv, rules), [rules]);
  const custom = useMemo<CurriculumResult>(() => {
    if (!state.data.csv) return { curriculum: null, error: null };
    try {
      return { curriculum: cleanCurriculum(state.data.csv.text, rules), error: null };
    } catch (e) {
      return { curriculum: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [state.data.csv, rules]);

  const curriculum = custom.curriculum ?? builtIn;
  const registrarState = useMemo(() => {
    const stored = state.data.registrar;
    if (!stored) return { file: null, error: null };
    try {
      return { file: parseRegistrarXlsx(base64ToBytes(stored.base64), stored.name), error: null };
    } catch (e) {
      return { file: null, error: e instanceof Error ? e.message : String(e) };
    }
  }, [state.data.registrar]);
  const term = useMemo(
    () =>
      buildTerm({
        curriculum,
        setup: state.setup,
        includedPrograms: state.data.includedPrograms,
        electiveChoices: state.data.electiveChoices,
        registrar: registrarState.file,
      }),
    [curriculum, state.setup, state.data.includedPrograms, state.data.electiveChoices, registrarState.file],
  );
  const order = useMemo(
    () => prioritize(term, curriculum, state.setup, state.priorities.weights, state.priorities.boosts),
    [term, curriculum, state.setup, state.priorities.weights, state.priorities.boosts],
  );
  const scheduleInput = useMemo<ScheduleInput>(
    () => ({
      sessions: term.sessions,
      units: order.units,
      rooms: state.setup.rooms,
      grid: state.setup.grid,
      pins: state.timetable.pins,
    }),
    [term, order, state.setup.rooms, state.setup.grid, state.timetable.pins],
  );
  const inputKey = useMemo(() => scheduleInputKey(scheduleInput), [scheduleInput]);

  const value = useMemo<StoreValue>(
    () => ({
      state,
      update,
      reset,
      curriculum,
      csvError: custom.error,
      csvName: custom.curriculum && state.data.csv ? state.data.csv.name : "sample-curriculum.csv (built in)",
      registrarFile: registrarState.file,
      registrarError: registrarState.error,
      term,
      order,
      scheduleInput,
      inputKey,
    }),
    [state, update, reset, custom, curriculum, registrarState, term, order, scheduleInput, inputKey],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used inside StoreProvider");
  return value;
}
