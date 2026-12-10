/**
 * A one-line account of what a video element says it is doing, shown with "Playback stalled" so a screenshot from a phone says why
 * (nothing loaded at the place, a jump that never finished, a network error ...). Pure: takes the few fields it reads.
 */
export interface ElementState {
  readyState: number;
  networkState: number;
  currentTime: number;
  duration: number;
  seeking: boolean;
  paused: boolean;
  buffered: { length: number; start(i: number): number; end(i: number): number };
  error: { code: number } | null;
}

const READY = ["nothing", "metadata", "current frame", "next frames", "enough"];
const NETWORK = ["empty", "idle", "loading", "no source"];

export function describeElement(el: ElementState): string {
  const loaded: string[] = [];
  for (let i = 0; i < Math.min(el.buffered.length, 3); i++) loaded.push(`${Math.round(el.buffered.start(i))}–${Math.round(el.buffered.end(i))}s`);
  return [
    `at ${el.currentTime.toFixed(1)}s of ${Number.isFinite(el.duration) ? `${Math.round(el.duration)}s` : "?"}`,
    `loaded ${loaded.length > 0 ? loaded.join(", ") : "none"}`,
    `data: ${READY[el.readyState] ?? el.readyState}`,
    `network: ${NETWORK[el.networkState] ?? el.networkState}`,
    ...(el.seeking ? ["seeking"] : []),
    ...(el.paused ? ["paused"] : []),
    ...(el.error ? [`error ${el.error.code}`] : []),
  ].join(" · ");
}

/** How far the file is loaded past the element's place (0 when nothing is loaded there): growing means it is still downloading. */
export function loadedAhead(el: Pick<ElementState, "currentTime" | "buffered">): number {
  for (let i = 0; i < el.buffered.length; i++) {
    if (el.buffered.start(i) <= el.currentTime + 0.5 && el.buffered.end(i) >= el.currentTime) return el.buffered.end(i) - el.currentTime;
  }
  return 0;
}
