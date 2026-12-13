import { schedule, type ScheduleInput, type ScheduleResult } from "../domain/scheduler";

type Reply = { id: number; result: ScheduleResult } | { id: number; error: string };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (r: ScheduleResult) => void; reject: (e: Error) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  worker = new Worker(new URL("../worker/scheduler.worker.ts", import.meta.url), { type: "module" });
  worker.onmessage = (e: MessageEvent<Reply>) => {
    const job = pending.get(e.data.id);
    if (!job) return;
    pending.delete(e.data.id);
    if ("error" in e.data) job.reject(new Error(e.data.error));
    else job.resolve(e.data.result);
  };
  worker.onerror = (e) => {
    for (const job of pending.values()) job.reject(new Error(e.message || "The scheduler stopped unexpectedly."));
    pending.clear();
    worker?.terminate();
    worker = null;
  };
  return worker;
}

export function runScheduler(input: ScheduleInput): Promise<ScheduleResult> {
  if (typeof Worker === "undefined") return Promise.resolve(schedule(input));
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, input });
  });
}
