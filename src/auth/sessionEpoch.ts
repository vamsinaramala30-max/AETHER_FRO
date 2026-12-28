/**
 * Monotonically increasing epoch representing the active browser auth session.
 * Zero imports so any store, service, or provider can guard stale async work
 * without introducing circular dependencies.
 */
let sessionEpoch = 0;

export function getSessionEpoch(): number {
  return sessionEpoch;
}

export function advanceSessionEpoch(): number {
  sessionEpoch += 1;
  return sessionEpoch;
}
