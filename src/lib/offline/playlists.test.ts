import { describe, expect, it } from "vitest";
import { listenRun, playlistAvailability } from "./playlists";
import type { DownloadRecord, OfflinePlaylistItem } from "./types";

const item = (id: string, kind: "watch" | "listen" = "listen"): OfflinePlaylistItem => ({ kind, ownerKind: "title", ownerId: id, title: id, subtitle: null });
const rec = (id: string, kind: "watch" | "listen" = "listen", status: DownloadRecord["status"] = "complete") => ({ id: `${kind}:title:${id}:`, kind, ownerKind: "title", ownerId: id, status }) as DownloadRecord;

describe("a playlist kept for offline", () => {
  it("finds each item's finished download, whatever its version, and nothing for one still downloading or missing", () => {
    const items = [item("a"), item("b"), item("c", "watch"), item("d")];
    const got = playlistAvailability(items, [rec("a"), rec("b", "listen", "downloading"), { ...rec("c", "watch"), id: "watch:title:c:720p" }]);
    expect(got.map((r) => r?.id ?? null)).toEqual(["listen:title:a:", null, "watch:title:c:720p", null]);
  });
  it("plays on through the songs after the one picked, passing over missing ones, up to the next video", () => {
    const items = [item("a"), item("b"), item("c"), item("v", "watch"), item("d")];
    const available = playlistAvailability(items, [rec("a"), rec("c"), rec("v", "watch"), rec("d")]);
    expect(listenRun(items, available, 0)).toEqual(["a", "c"]);
    expect(listenRun(items, available, 4)).toEqual(["d"]);
    expect(listenRun(items, available, 1)).toEqual(["c"]); // the one picked isn't here: it starts from the next that is
  });
});
