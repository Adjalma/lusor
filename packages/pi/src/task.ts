import { failure, result, type ToolResult } from "./format.ts";

const DEFAULT_WAIT_SECONDS = 60;

interface Task<S extends { status: string }> {
  id: string | undefined;
  start: () => Promise<string>;
  read: (id: string, signal: AbortSignal) => Promise<S>;
  running: (status: S) => boolean;
  present: (id: string, status: S, finished: boolean) => ToolResult | Promise<ToolResult>;
  tool: string;
  label: string;
  waitSeconds: number | undefined;
  signal: AbortSignal | undefined;
  onUpdate: ((partial: ToolResult) => void) | undefined;
  intervalMs?: number;
}

function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

async function readWithin<S extends { status: string }>(task: Task<S>, id: string, ms: number): Promise<S | undefined> {
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(), Math.max(ms, 0));
  const expired = new Promise<undefined>((resolve) => budget.signal.addEventListener("abort", () => resolve(undefined), { once: true }));
  const signal = task.signal ? AbortSignal.any([task.signal, budget.signal]) : budget.signal;
  try {
    return await Promise.race([task.read(id, signal), expired]);
  } catch (error) {
    if (budget.signal.aborted && !task.signal?.aborted) return undefined;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export async function track<S extends { status: string }>(task: Task<S>): Promise<ToolResult> {
  let id = task.id;
  if (id === undefined) {
    try {
      id = await task.start();
    } catch (error) {
      throw failure(error);
    }
  }
  const taskId = id;
  const startedHere = task.id === undefined;
  const began = Date.now();
  const deadline = began + (task.waitSeconds ?? DEFAULT_WAIT_SECONDS) * 1000;
  let last: S | undefined;
  let finished = false;
  try {
    for (;;) {
      const budget = deadline - Date.now();
      if (budget <= 0) break;
      const status = await readWithin(task, taskId, budget);
      if (status === undefined) break;
      last = status;
      if (!task.running(status)) {
        finished = true;
        break;
      }
      const left = deadline - Date.now();
      if (left <= 0) break;
      task.onUpdate?.(
        result(`${task.label} ${taskId}: ${status.status}, ${Math.round((Date.now() - began) / 1000)}s`, [], {
          id: taskId,
          status: status.status,
          finished: false,
        }),
      );
      await pause(Math.min(task.intervalMs ?? 3000, left), task.signal);
      if (task.signal?.aborted) break;
    }
  } catch (error) {
    throw failure(error, startedHere ? { id: taskId, tool: task.tool } : undefined);
  }
  if (last === undefined) {
    return result(
      `${task.label} ${taskId}: status unknown`,
      [`Its status was not read within the wait. Call ${task.tool} with id "${taskId}" and a positive wait_seconds to read it. Do not start it again.`],
      { id: taskId, status: "unknown", finished: false },
    );
  }
  return task.present(taskId, last, finished);
}
