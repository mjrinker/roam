/** Picture books read page by page: the player stops just before each new chapter (page) and carries on when played again. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlayer, type AudioPlayerState } from "./audio-player-provider";

const CHAPTERS = [
  { title: "Page 1", startSeconds: 0 },
  { title: "Page 2", startSeconds: 10 },
  { title: "Page 3", startSeconds: 20 },
];
const manifestFor = (id: string) => ({
  titleId: id, name: `Book ${id}`, authors: [], narrators: [], seriesName: null, seriesPosition: null, coverUrl: null, albumId: null,
  durationSeconds: 30, segments: [{ index: 0, startSeconds: 0, durationSeconds: 30 }], chapters: CHAPTERS, resumeSeconds: 0, defaultRate: null,
  urls: [{ index: 0, url: `https://box.example/${id}.m4b`, expiresAt: new Date(Date.now() + 3600_000).toISOString() }],
});
let state: AudioPlayerState;
const audioEl = () => ({ src: "", currentTime: 0, readyState: 4, playbackRate: 1, defaultPlaybackRate: 1, preservesPitch: true, paused: true, ended: false, addEventListener: vi.fn(), removeEventListener: vi.fn(), pause: vi.fn(), play: vi.fn(async () => undefined), load: vi.fn(), removeAttribute: vi.fn() });

async function playing(id: string) {
  state = { book: null, status: "idle", error: null, buffering: false, position: 0, rate: 1, sleep: null, sleepMinutesLeft: null, chapterIndex: -1, listPosition: null, crossfade: 0, pageHeld: false };
  const { actions, internals } = createPlayer((u) => (state = typeof u === "function" ? u(state) : u));
  const el = audioEl();
  el.pause.mockImplementation(() => void (el.paused = true));
  el.play.mockImplementation(async () => void (el.paused = false));
  internals.attach(el as never);
  await actions.load(id, { autoplay: false });
  el.src = "https://box.example/x.m4b";
  el.paused = false;
  return { actions, internals, el };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", async (url: string) => {
    const m = /audiobooks\/([^/]+)\/manifest/.exec(url);
    return m ? new Response(JSON.stringify(manifestFor(m[1])), { status: 200 }) : new Response("{}", { status: 200 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("stopping at the end of each page", () => {
  it("stops just before the next page, keeping this page, and plays on into the next one", async () => {
    const p = await playing("pb");
    p.actions.holdAtPageEnds("pb");
    expect(p.internals.checkPageHold(5)).toBe(false);
    expect(p.internals.checkPageHold(9.95)).toBe(true);
    expect(p.el.pause).toHaveBeenCalled();
    expect(state.pageHeld).toBe(true);
    expect(state.chapterIndex).toBe(0); // still the first page
    expect(p.el.currentTime).toBeCloseTo(9.95);
    // Play: on into page 2, and it stops again at the end of that one.
    p.actions.play();
    expect(p.el.currentTime).toBe(10);
    expect(state.pageHeld).toBe(false);
    expect(state.chapterIndex).toBe(1);
    p.el.paused = false;
    expect(p.internals.checkPageHold(15)).toBe(false);
    expect(p.internals.checkPageHold(19.9)).toBe(true);
    expect(state.chapterIndex).toBe(1);
  });

  it("catches a page end the position updates jumped past, and stops on time between them", async () => {
    const p = await playing("pb");
    p.actions.holdAtPageEnds("pb");
    // An update a little after the page ended still stops at the end of the page being read, not the next one.
    expect(p.internals.checkPageHold(10.2)).toBe(true);
    expect(state.chapterIndex).toBe(0);

    const q = await playing("pb2");
    q.actions.holdAtPageEnds("pb2");
    q.el.currentTime = 9;
    expect(q.internals.checkPageHold(9)).toBe(false); // a second to go: a timer is set for the end of the page
    q.el.currentTime = 9.95;
    vi.advanceTimersByTime(1000);
    expect(state.pageHeld).toBe(true);
  });

  it("never stops at the last page's end, another book, or with the mode off", async () => {
    const p = await playing("pb");
    p.actions.holdAtPageEnds("pb");
    p.actions.jumpToChapter(2);
    expect(p.internals.checkPageHold(29.9)).toBe(false);

    const other = await playing("other");
    other.actions.holdAtPageEnds("pb");
    expect(other.internals.checkPageHold(9.95)).toBe(false);

    const off = await playing("pb");
    expect(off.internals.checkPageHold(9.95)).toBe(false);
  });

  it("lets go of a stop when the reader moves to another page, or turns the mode off", async () => {
    const p = await playing("pb");
    p.actions.holdAtPageEnds("pb");
    p.internals.checkPageHold(9.95);
    p.actions.jumpToChapter(2);
    expect(state.pageHeld).toBe(false);
    expect(state.chapterIndex).toBe(2);

    p.actions.jumpToChapter(0);
    p.el.paused = false;
    p.internals.checkPageHold(9.95);
    p.actions.holdAtPageEnds(null);
    expect(state.pageHeld).toBe(false);
    p.el.paused = false;
    expect(p.internals.checkPageHold(19.95)).toBe(false);
  });
});
