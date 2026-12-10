import { describe, expect, it } from "vitest";
import { createPlayerLog, hostOf } from "./debug-log";

const el = (over: Partial<Parameters<ReturnType<typeof createPlayerLog>["event"]>[2]> = {}) => ({
  readyState: 1, networkState: 2, currentTime: 12.345, duration: 100, seeking: false, paused: true, error: null, src: "https://dl.boxcloud.com/x?token=secret",
  buffered: { length: 1, start: () => 0, end: () => 20 },
  ...over,
});

describe("the player's debug log", () => {
  it("records events with the element's state and times since it opened, keeping no address but the host", () => {
    let t = 1000;
    const log = createPlayerLog(() => t);
    t = 1250;
    log.event("loadstart", 0, el());
    log.note("press play", { result: "NotAllowedError" });
    expect(log.entries()).toEqual([
      { t: 250, e: "loadstart", s: 0, ct: 12.35, d: 100, rs: 1, ns: 2, p: true, sk: false, b: "0.0-20.0", err: null, host: "dl.boxcloud.com" },
      { t: 250, e: "@press play", result: "NotAllowedError" },
    ]);
    expect(JSON.stringify(log.entries())).not.toContain("secret");
  });
  it("keeps time updates to one a second per element, and only the latest entries", () => {
    let t = 0;
    const log = createPlayerLog(() => t);
    for (let i = 0; i < 10; i++) {
      t += 200;
      log.event("timeupdate", 0, el());
    }
    expect(log.entries()).toHaveLength(2);
    for (let i = 0; i < 400; i++) log.event("waiting", 1, el());
    expect(log.entries()).toHaveLength(300);
  });
  it("is eventful once something stalled or the player stepped in, and starts over when cleared", () => {
    const log = createPlayerLog();
    log.event("playing", 0, el());
    expect(log.eventful).toBe(false);
    log.event("stalled", 0, el());
    expect(log.eventful).toBe(true);
    log.clear();
    expect([log.eventful, log.entries()]).toEqual([false, []]);
  });
  it("names a link's host, or blob for a file on this device", () => {
    expect([hostOf("https://a.example/x?y"), hostOf("blob:https://roam/1"), hostOf(undefined), hostOf("::")]).toEqual(["a.example", "blob", null, "?"]);
  });
});
