import { describe, expect, it } from "vitest";
import { defaultVersionRows, describeVersions, effectiveHeight, groupRowsByVersion, MAX_CHOSEN_MBPS, pickVersion, streamableVersions, versionMbps } from "./versions";

const row = (versionLabel: string, width: number | null = null, height: number | null = null) => ({ versionLabel, width, height });

describe("describeVersions", () => {
  it("lists versions best first and names them from the picture when it has been probed", () => {
    const v = describeVersions([row("720p", 1280, 720), row("4k", 3840, 2160), row("1080p", 1920, 800)]);
    expect(v.map((x) => [x.label, x.name, x.height])).toEqual([["4k", "4K", 2160], ["1080p", "1080p", 1080], ["720p", "720p", 720]]);
  });
  it("falls back to the label before anything is probed, and calls a file with no label the original", () => {
    const v = describeVersions([row(""), row("1080p"), row("4k")]);
    expect(v.map((x) => [x.label, x.name])).toEqual([["4k", "4K"], ["1080p", "1080p"], ["", "Original"]]);
  });
  it("tells two same-resolution versions apart by the words in their labels", () => {
    const v = describeVersions([row("1080p bluray", 1920, 1080), row("1080p web", 1920, 1080)]);
    expect(v.map((x) => x.name)).toEqual(["1080p (bluray)", "1080p (web)"]);
  });
  it("calls a version by the resolution in its label, even when two probe as the same picture (a 360p copy that probes as 480p)", () => {
    const v = describeVersions([row("480p", 854, 480), row("360p", 854, 480)]);
    expect(v.map((x) => [x.label, x.name])).toEqual([["360p", "360p"], ["480p", "480p"]]);
    expect(describeVersions([row("4k", 3840, 1600), row("1080P", 1920, 1080)]).map((x) => x.name)).toEqual(["4K", "1080p"]);
  });
  it("still names a version with no resolution in its label from the picture, and tells apart extras on one resolution", () => {
    expect(describeVersions([row("extended", 1920, 1080)])[0].name).toBe("1080p");
    expect(describeVersions([row("1080p bluray", 1920, 1080), row("1080p web", 1280, 720)]).map((x) => x.name)).toEqual(["1080p (bluray)", "1080p (web)"]);
  });
  it("counts only the first probed part of a version", () => {
    expect(describeVersions([row("4k"), row("4k", 3840, 2160)])[0].name).toBe("4K");
  });
});

describe("pickVersion", () => {
  const versions = describeVersions([row("4k", 3840, 2160), row("1080p", 1920, 1080), row("720p", 1280, 720)]);
  it("takes an explicit request that exists", () => {
    expect(pickVersion(versions, "720p", 2160)).toBe("720p");
  });
  it("ignores a request that doesn't exist", () => {
    expect(pickVersion(versions, "480p", null)).toBe("4k");
  });
  it("takes the highest with no preference", () => {
    expect(pickVersion(versions, null, null)).toBe("4k");
  });
  it("takes the closest to a preferred height, the lower one on a tie", () => {
    expect(pickVersion(versions, null, 1080)).toBe("1080p");
    expect(pickVersion(versions, null, 950)).toBe("1080p"); expect(pickVersion(versions, null, 900)).toBe("720p");
    expect(pickVersion(versions, null, 540)).toBe("720p");
    expect(pickVersion(versions, null, 4000)).toBe("4k");
    expect(pickVersion(describeVersions([row("1080p", 1920, 1080), row("480p", 854, 480)]), null, 780)).toBe("480p"); // 300 vs 300: lower
  });
  it("copes with versions of unknown height and with none at all", () => {
    expect(pickVersion([{ label: "x", name: "x", height: null }], null, 720)).toBe("x");
    expect(pickVersion([], "1080p", null)).toBe("");
  });
});

describe("defaultVersionRows and grouping", () => {
  it("keeps only the best version's rows, parts and all", () => {
    const rows = [row("1080p", 1920, 1080), row("4k", 3840, 2160), row("4k", 3840, 2160)];
    expect(defaultVersionRows(rows)).toHaveLength(2);
    expect(defaultVersionRows([])).toEqual([]);
  });
  it("groups by label", () => {
    expect([...groupRowsByVersion([row("a"), row("b"), row("a")]).keys()]).toEqual(["a", "b"]);
  });
  it("works out a height from width alone", () => {
    expect(effectiveHeight(3840, null)).toBe(2160);
    expect(effectiveHeight(null, null)).toBeNull();
  });
});

describe("leaving out a version too heavy to stream when the player chooses", () => {
  const row = (versionLabel: string, boxFileId: string, sizeBytes: number | null, durationSeconds: number | null) => ({ versionLabel, width: null, height: null, boxFileId, sizeBytes, durationSeconds });
  it("works out each version's bitrate from its files, each file once", () => {
    const mbps = versionMbps([
      row("1080p", "a", 1_817_438_969, 523), // David's 1080p parts: ~27.8 Mbps
      row("1080p", "b", 1_821_030_211, 533),
      row("720p", "c", 1_298_263_593, 3078),
      row("720p", "c", 1_298_263_593, 3078), // the same file for a second owner: counted once
      row("480p", "d", null, 3139),
    ]);
    expect(mbps.get("1080p")).toBeCloseTo(27.6, 0);
    expect(mbps.get("720p")).toBeCloseTo(3.37, 1);
    expect(mbps.get("480p")).toBeNull();
  });
  it("keeps versions within the limit (and those of unknown rate), or all of them when none is", () => {
    const v = (label: string, height: number) => ({ label, name: label, height });
    const versions = [v("1080p", 1080), v("720p", 720), v("480p", 480)];
    expect(streamableVersions(versions, new Map([["1080p", MAX_CHOSEN_MBPS + 7], ["720p", 3.4], ["480p", null]])).map((x) => x.label)).toEqual(["720p", "480p"]);
    expect(pickVersion(streamableVersions(versions, new Map([["1080p", 27]])), null, 1080)).toBe("720p");
    expect(streamableVersions(versions, new Map([["1080p", 30], ["720p", 25], ["480p", 21]]))).toHaveLength(3);
  });
});
