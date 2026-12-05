/**
 * The per-model lock every turn on an OpenAI subscription AI Model holds, in
 * the harness and the official Codex runtime alike. Process-local: the
 * subscription topology is one trusted App process (see AGENTS.md).
 */

const modelLockTails = new Map<string, Promise<void>>();

/**
 * Whether a turn holds, or waits for, this subscription model's lock right
 * now. A server-side check that needs the model *during* another turn — the
 * Decision screen runs while the asking employee's own turn waits on its tool
 * call — must not queue behind that turn: it would wait for itself.
 */
export function subscriptionModelBusy(modelId: string): boolean {
  return modelLockTails.has(modelId);
}

/**
 * A ChatGPT sign-in's refresh token rotates every time it is used, and a token
 * used twice can end the sign-in. Turns on one subscription model take turns —
 * across every AI Employee it is attached to — so no two ever refresh it at
 * once: the harness refreshes it during a turn (`agent/chatgptSession.ts`), and
 * the Codex app-server during an access-token turn.
 */
export async function withSubscriptionModelLock<T>(
  modelId: string,
  signal: AbortSignal | undefined,
  run: () => Promise<T>,
  /**
   * Told when this turn has to queue behind another one on the same AI Model
   * (`waiting`) and when it gets the model (`done`), so a Member watching the
   * turn sees why nothing is happening yet. Not called when the lock is free.
   */
  onWait?: (state: "waiting" | "done") => void,
): Promise<T> {
  const previous = modelLockTails.get(modelId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.catch(() => undefined).then(() => current);
  modelLockTails.set(modelId, tail);

  try {
    let waited = false;
    if (onWait) {
      // A lock already free settles within a few microtasks; one macrotask
      // later, anything still pending is a real queue.
      let settled = false;
      void previous.then(
        () => (settled = true),
        () => (settled = true),
      );
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!settled && !signal?.aborted) {
        waited = true;
        notifyLockWait(onWait, "waiting");
      }
    }
    await waitForLock(previous, signal);
    if (waited) notifyLockWait(onWait, "done");
    if (signal?.aborted) throw abortError();
    return await run();
  } finally {
    release();
    void tail.finally(() => {
      if (modelLockTails.get(modelId) === tail) modelLockTails.delete(modelId);
    });
  }
}

function notifyLockWait(
  onWait: ((state: "waiting" | "done") => void) | undefined,
  state: "waiting" | "done",
): void {
  try {
    onWait?.(state);
  } catch {
    // An observer must never decide who holds the model.
  }
}

async function waitForLock(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await previous;
    return;
  }
  if (signal.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(abortError());
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    previous.then(
      () => {
        cleanup();
        resolve();
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function abortError(): Error {
  const error = new Error("The OpenAI subscription turn was aborted.");
  error.name = "AbortError";
  return error;
}
