// The caller disposes the link when the operation settles, including when a
// long-lived source signal outlives many individual range reads.
export function combineAbortSignals(...inputs) {
  const signals = [...new Set(inputs.filter(Boolean))];
  const dispose = () => {};
  if (signals.length < 2) return { signal: signals[0], dispose };
  if (typeof AbortSignal.any === "function") return { signal: AbortSignal.any(signals), dispose };

  const controller = new AbortController();
  const unlink = () => signals.forEach((signal) => signal.removeEventListener("abort", abort));
  const abort = (event) => {
    controller.abort(event.target.reason);
    unlink();
  };
  const alreadyAborted = signals.find((signal) => signal.aborted);
  if (alreadyAborted) controller.abort(alreadyAborted.reason);
  else signals.forEach((signal) => signal.addEventListener("abort", abort, { once: true }));
  return { signal: controller.signal, dispose: unlink };
}
