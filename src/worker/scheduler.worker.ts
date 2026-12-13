import { schedule, type ScheduleInput } from "../domain/scheduler";

interface Request {
  id: number;
  input: ScheduleInput;
}

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Request>) => void) | null;
  postMessage: (message: unknown) => void;
};

scope.onmessage = (e) => {
  try {
    scope.postMessage({ id: e.data.id, result: schedule(e.data.input) });
  } catch (err) {
    scope.postMessage({ id: e.data.id, error: err instanceof Error ? err.message : String(err) });
  }
};
