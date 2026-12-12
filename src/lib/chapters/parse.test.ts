import { describe, expect, it } from "vitest";
import { chapterFileKind, chapterFileVideoBase, isChapterFile, parseChapterFile, parseChapterNames, parseChapterText, parseClock, parseFfmetadata, parseMatroskaXml, parseWebVtt } from "./parse";

describe("chapter file names", () => {
  it("knows a chapter file and the video it belongs to", () => {
    expect(isChapterFile("The Matrix (1999).chapters.xml")).toBe(true);
    expect(isChapterFile("Show - S01E01.CHAPTERS.TXT")).toBe(true);
    expect(isChapterFile("Movie.chapters.vtt")).toBe(true);
    expect(isChapterFile("Movie.chapters.srt")).toBe(false);
    expect(isChapterFile("Movie.mp4")).toBe(false);
    expect(chapterFileVideoBase("Movie - pt1.chapters.txt")).toBe("Movie - pt1");
    expect(chapterFileVideoBase("Movie.mp4")).toBeNull();
  });
  it("knows the folder's own chapter files and the (ff)metadata names, with or without a name in front", () => {
    for (const name of ["chapters.txt", "Chapters.XML", "chapters.vtt", "metadata.txt", "ffmetadata.txt", "Movie (2020) {edition-Extended}.metadata.txt", "Movie.ffmetadata.txt"]) {
      expect(isChapterFile(name), name).toBe(true);
    }
    expect(isChapterFile("notes.txt")).toBe(false);
    expect(isChapterFile("mychapters.txt")).toBe(false);
    expect(chapterFileVideoBase("chapters.txt")).toBe("");
    expect(chapterFileVideoBase("Movie (2020).ffmetadata.txt")).toBe("Movie (2020)");
    expect(chapterFileVideoBase("Movie (2020).metadata.txt")).toBe("Movie (2020)");
    expect(chapterFileKind("Movie.ffmetadata.txt")).toBe("ffmetadata");
    expect(chapterFileKind("metadata.txt")).toBe("ffmetadata");
    expect(chapterFileKind("Movie.chapters.txt")).toBe("txt");
    expect(chapterFileKind("chapters.xml")).toBe("xml");
  });
});

describe("FFmetadata", () => {
  const ff = ";FFMETADATA1\ntitle=The Movie\n\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=600000\ntitle=Opening \\= titles\n[CHAPTER]\nTIMEBASE=1/90000\nSTART=54000000\nEND=99000000\ntitle=The chase\n[CHAPTER]\nSTART=1200000\n[STREAM]\ntitle=not a chapter\n";
  it("reads each chapter's start in its time base, and its title", () => {
    expect(parseFfmetadata(ff)).toEqual([
      { title: "Opening = titles", startSeconds: 0 },
      { title: "The chase", startSeconds: 600 },
      { title: "", startSeconds: 1200 },
    ]);
  });
  it("is read from metadata.txt, ffmetadata.txt and a .chapters.txt that starts like one", () => {
    for (const name of ["metadata.txt", "Movie.ffmetadata.txt", "chapters.txt", "Movie.chapters.txt"]) expect(parseChapterFile(name, ff), name).toHaveLength(3);
  });
  it("gives nothing without chapter sections", () => {
    expect(parseFfmetadata(";FFMETADATA1\ntitle=Just tags\n")).toEqual([]);
    expect(parseChapterFile("metadata.txt", "some notes about the movie")).toEqual([]);
  });
});

describe("a chapters.txt of names only", () => {
  it("lists the names in order, skipping blank and comment lines", () => {
    expect(parseChapterNames("chapters.txt", "\uFEFFOpening\n\n# a note\nThe chase\r\n  Finale  \n")).toEqual(["Opening", "The chase", "Finale"]);
  });
  it("is not names when the file has times, is FFmetadata, or isn't a .chapters.txt", () => {
    expect(parseChapterNames("chapters.txt", "0:00 Opening\n5:00 The chase")).toBeNull();
    expect(parseChapterNames("chapters.txt", ";FFMETADATA1\n[CHAPTER]\nSTART=0\n")).toBeNull();
    expect(parseChapterNames("metadata.txt", "Opening\nThe chase")).toBeNull();
    expect(parseChapterNames("Movie.chapters.xml", "Opening")).toBeNull();
    expect(parseChapterNames("chapters.txt", "\n# only a comment\n")).toBeNull();
    expect(parseChapterNames("chapters.txt", "just one line")).toBeNull();
  });
});

describe("parseClock", () => {
  it("reads clock times", () => {
    expect(parseClock("1:02:30")).toBe(3750);
    expect(parseClock("02:30")).toBe(150);
    expect(parseClock("00:05:00.500")).toBe(300.5);
    expect(parseClock("00:00:05,250")).toBe(5.25);
    expect(parseClock("00:05:00.000000000")).toBe(300);
    expect(parseClock("90")).toBe(90);
  });
  it("refuses what isn't a time", () => {
    for (const bad of ["", "abc", "1:2:3:4", "-5", "12:xx", "99999999"]) expect(parseClock(bad), bad).toBeNull();
  });
});

describe("Matroska XML", () => {
  const xml = `<?xml version="1.0"?><Chapters><EditionEntry>
    <ChapterAtom><ChapterTimeStart>00:00:00.000000000</ChapterTimeStart><ChapterDisplay><ChapterString>Opening &amp; titles</ChapterString><ChapterLanguage>eng</ChapterLanguage></ChapterDisplay></ChapterAtom>
    <ChapterAtom><ChapterTimeStart>00:10:30.250000000</ChapterTimeStart><ChapterDisplay><ChapterString>The chase</ChapterString></ChapterDisplay>
      <ChapterAtom><ChapterTimeStart>00:12:00.000000000</ChapterTimeStart><ChapterDisplay><ChapterString>Nested</ChapterString></ChapterDisplay></ChapterAtom>
    </ChapterAtom>
    <ChapterAtom><ChapterFlagHidden>1</ChapterFlagHidden><ChapterTimeStart>00:20:00.000000000</ChapterTimeStart><ChapterDisplay><ChapterString>Hidden</ChapterString></ChapterDisplay></ChapterAtom>
  </EditionEntry></Chapters>`;
  it("reads each visible atom's time and name, including nested ones", () => {
    expect(parseMatroskaXml(xml)).toEqual([
      { title: "Opening & titles", startSeconds: 0 },
      { title: "The chase", startSeconds: 630.25 },
      { title: "Nested", startSeconds: 720 },
    ]);
  });
  it("gives nothing for broken input", () => {
    expect(parseMatroskaXml("<Chapters><ChapterAtom><ChapterTimeStart>soon")).toEqual([]);
    expect(parseMatroskaXml("not xml at all")).toEqual([]);
  });
});

describe("text chapters", () => {
  it("reads the OGM simple format", () => {
    const txt = "CHAPTER01=00:00:00.000\nCHAPTER01NAME=Opening\nCHAPTER02=00:12:34.500\nCHAPTER02NAME=Heist\nCHAPTER03=01:30:00.000\n";
    expect(parseChapterText(txt)).toEqual([
      { title: "Opening", startSeconds: 0 },
      { title: "Heist", startSeconds: 754.5 },
      { title: "", startSeconds: 5400 },
    ]);
  });
  it("reads one chapter per line, in the ways people write them", () => {
    const txt = "﻿# my chapters\n0:00 Opening\n[12:34] The heist\n1:02:30 - Finale\n(1:30:00) Credits\nnot a chapter\n";
    expect(parseChapterText(txt)).toEqual([
      { title: "Opening", startSeconds: 0 },
      { title: "The heist", startSeconds: 754 },
      { title: "Finale", startSeconds: 3750 },
      { title: "Credits", startSeconds: 5400 },
    ]);
  });
});

describe("WebVTT", () => {
  it("takes each cue's start as a chapter and its text as the title", () => {
    const vtt = "WEBVTT\n\nintro\n00:00:00.000 --> 00:05:00.000\nOpening\n\n2\n00:05:00.000 --> 00:09:59.000\n<b>The</b> middle\nof it\n";
    expect(parseWebVtt(vtt)).toEqual([
      { title: "Opening", startSeconds: 0 },
      { title: "The middle of it", startSeconds: 300 },
    ]);
  });
});

describe("parseChapterFile", () => {
  it("picks the parser by extension and never throws", () => {
    expect(parseChapterFile("a.chapters.txt", "0:00 One\n5:00 Two")).toHaveLength(2);
    expect(parseChapterFile("a.chapters.xml", "garbage")).toEqual([]);
    expect(parseChapterFile("a.mp4", "0:00 One")).toEqual([]);
  });
  it("caps what a huge file can produce", () => {
    const big = Array.from({ length: 5000 }, (_, i) => `${Math.floor(i / 60)}:${String(i % 60).padStart(2, "0")} Chapter`).join("\n");
    expect(parseChapterText(big).length).toBeLessThanOrEqual(500);
  });
});
