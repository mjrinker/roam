import { describe, expect, it } from "vitest";
import { downloadOwner } from "./download-playlist-button";

describe("what of a playlist item can be downloaded", () => {
  it("is an episode, a movie, a show (as its episodes) or an audiobook or song, and never a picture or an eBook", () => {
    expect(downloadOwner({ episodeId: "e", titleId: null, titleKind: null })).toEqual({ kind: "episode", id: "e" });
    for (const kind of ["movie", "show", "audiobook"] as const) expect(downloadOwner({ episodeId: null, titleId: "t", titleKind: kind })).toEqual({ kind: "title", id: "t" });
    expect(downloadOwner({ episodeId: null, titleId: "t", titleKind: "photo" })).toBeNull();
    expect(downloadOwner({ episodeId: null, titleId: "t", titleKind: "ebook" })).toBeNull();
  });
});
