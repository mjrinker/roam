#!/usr/bin/env python3
r"""
Re-encodes MPEG-4 Part 2 ("mp4v", the DivX/Xvid kind) videos to H.264 + AAC, working on a folder on this computer (for example your Box
Drive folder). Chrome, Edge and Firefox can't decode MPEG-4 Part 2, so in Roam such a video plays sound with no picture. Roam itself is
not touched: once the new files are in your storage, scan the library and Roam picks them up.

What it does with each MPEG-4 Part 2 video it finds under the folder:

  * An extra (in a "Trailers", "Behind The Scenes", "Featurettes", "Extras" ... subfolder, or named "<name>-trailer.mp4",
    "<name>-behindthescenes.mp4" ...): encodes it to H.264/AAC, renames the original to "<name>.old.mp4" (Roam then ignores it) and puts
    the new file in its place, under its original name.

  * A movie or episode version ("Onward (2020) - 480p - pt1.mp4", "pt2" ...): joins its parts into ONE H.264/AAC file named
    "Onward (2020) - 480p.mp4", and renames the originals to "Onward (2020) - 480p MPEG-4 - pt1.mp4" ... (and their ".aac.mp4" copies
    to match), so the old and new are separate versions in Roam. Safari, which can play MPEG-4 Part 2, may still pick the old one.
    A file with no resolution in its name is named for its picture height ("Movie (2020).mp4" -> "Movie (2020) - 480p.mp4", the
    original becoming "Movie (2020) - 480p MPEG-4.mp4").

The audio becomes AAC (up to 5.1), so the new files need no ".aac.mp4" copy. Each encode is written to a scratch folder first and only
moved into place when it has worked; the originals are renamed just before. Safe to run again: anything already done is skipped.

Needs ffmpeg and ffprobe (Ubuntu/WSL: sudo apt install ffmpeg). Run a dry run first:

    python3 scripts/reencode_mp4v.py "/mnt/c/Users/<you>/Box/Movies" --dry-run
    python3 scripts/reencode_mp4v.py "/mnt/c/Users/<you>/Box/Movies"

Options:
    --dry-run          say what would be done, change nothing
    --only movies|extras
    --limit N          stop after N videos (an extra, or one movie version with all its parts)
    --crf N            x264 quality (default 20, as the original conversions used; lower = better and bigger)
    --preset NAME      x264 preset (default medium; slower = smaller, much slower to encode)
    --tmp DIR          scratch folder (needs room for one encode; default: the system's temp folder)
    --name FILE_NAME   only this file, found by name anywhere under the folder; repeat for more (all parts of a split version
                       together, as they become one file). Only the named files are probed. See reencode_mp4v_movies.bat.
    --in FOLDER        only search the folder's subfolders with this name (wildcards allowed: "Mulan (1998)*"); repeat for more.
                       With --name, this saves walking every movie's folder (slow on Box Drive).

Works on Windows too (with Python and ffmpeg installed there): py scripts\reencode_mp4v.py "B:\Box\Movies" --dry-run
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

VIDEO_EXTENSIONS = {".mp4", ".m4v", ".mov"}
VARIANT_SUFFIX = ".aac"  # "<name>.aac.mp4": Roam's browser-friendly audio copy of "<name>.mp4"
BOX_MAX_BYTES = int(1.9 * 1024**3)  # Box's upload limit on most plans; a bigger file is reported, not uploaded by Box Drive
RUNGS = [2160, 1440, 1080, 720, 480, 360, 240, 144]
OLD_LABEL_WORD = "MPEG-4"  # what an original's version label gets ("480p MPEG-4") once its H.264 copy is made

# Roam's extras rules (src/lib/extras/categories.ts): a subfolder named for the type, or a "-<type>" suffix on the file name.
EXTRA_FOLDERS = {
    "trailers", "trailer", "behindthescenes", "deletedscenes", "deletedscene", "featurettes", "featurette", "interviews", "interview",
    "scenes", "scene", "shorts", "short", "other", "extras",
}
EXTRA_SUFFIX_RE = re.compile(
    r"-(?:trailer|behindthescenes|deleted|featurette|interview|scene|short|other)\d*"
    r"(?:[\s._-]+(?:(?:cd|disc|disk|dvd|part|pt)\s*\d+|\d{3,4}p|[248]k|uhd|fhd|qhd|hd|sd|old|copy|\{[^}]*\}|\[[^\]]*\]))*\s*$",
    re.IGNORECASE,
)
# Roam's resolution label (src/lib/scan/conventions.ts): a " - " segment starting with a resolution word; the LAST one counts.
VERSION_LABEL_RE = re.compile(r"^(?:\d{3,4}p|[248]k|uhd|fhd|qhd|hd|sd)(?:\s+\S.*)?$", re.IGNORECASE)
PART_RE = re.compile(r"^(?:cd|disc|disk|dvd|part|pt)\s*0*(\d+)$", re.IGNORECASE)


def is_variant(path: Path) -> bool:
    return path.stem.lower().endswith(VARIANT_SUFFIX)


def variant_name(name: str) -> str:
    stem, ext = os.path.splitext(name)
    return f"{stem}{VARIANT_SUFFIX}{ext}"


def is_extra(path: Path) -> bool:
    if re.sub(r"[^a-z]", "", path.parent.name.lower()) in EXTRA_FOLDERS:
        return True
    return bool(EXTRA_SUFFIX_RE.search(path.stem))


def probe(path: Path) -> dict | None:
    """The first video and audio streams' details, or None when ffprobe can't read the file."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(path)],
        capture_output=True, text=True,
    )
    if out.returncode != 0:
        return None
    data = json.loads(out.stdout or "{}")
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {"video": video, "audio": audio, "duration": float(data.get("format", {}).get("duration") or 0)}


def is_mpeg4_part2(info: dict | None) -> bool:
    v = (info or {}).get("video") or {}
    return v.get("codec_name") == "mpeg4" or v.get("codec_tag_string") == "mp4v"


@dataclass
class Name:
    """A movie/episode file name taken apart the way Roam reads it: title segments, resolution label, part number, extension."""
    segments: list[str]  # the " - " segments without the label and the part marker
    label: str | None  # e.g. "480p", as written
    part: int | None
    ext: str

    @staticmethod
    def parse(file_name: str) -> "Name":
        stem, ext = os.path.splitext(file_name)
        segments = re.split(r"\s+-\s+", stem)
        part = None
        if len(segments) > 1 and PART_RE.match(segments[-1].strip()):
            part = int(PART_RE.match(segments[-1].strip()).group(1))
            segments = segments[:-1]
        label = None
        for i in range(len(segments) - 1, 0, -1):  # never the first segment: that's the title
            if VERSION_LABEL_RE.match(segments[i].strip()):
                label = segments[i].strip()
                segments = segments[:i] + segments[i + 1:]
                break
        return Name(segments, label, part, ext)

    def build(self, label: str | None, part: int | None, ext: str | None = None) -> str:
        segs = list(self.segments)
        if label:
            segs.append(label)
        if part is not None:
            segs.append(f"pt{part}")
        return " - ".join(segs) + (ext if ext is not None else self.ext)


def label_for_height(width: int, height: int) -> str:
    """The ladder rung a picture is (a cropped widescreen 1920x800 is still 1080p), like Roam's own naming."""
    effective = max(height, round(width * 9 / 16))
    return f"{min(RUNGS, key=lambda r: abs(r - effective))}p"


@dataclass
class Job:
    kind: str  # "extra" or "version"
    folder: Path
    inputs: list[Path]  # in play order
    output_name: str
    renames: list[tuple[Path, str]] = field(default_factory=list)  # (original, new name), done just before the new file goes in
    info: dict | None = None
    duration: float = 0.0

    @property
    def label(self) -> str:
        first = self.inputs[0]
        more = f" (+{len(self.inputs) - 1} more part{'s' if len(self.inputs) > 2 else ''})" if len(self.inputs) > 1 else ""
        return f"{first.parent.name}/{first.name}{more}"


def search_folders(root: Path, patterns: list[str] | None) -> list[Path]:
    """Where to look: the whole folder, or only its subfolders whose names match one of the patterns ("Mulan (1998)*")."""
    if not patterns:
        return [root]
    return sorted(p for p in root.iterdir() if p.is_dir() and any(fnmatch.fnmatch(p.name.lower(), pat.lower()) for pat in patterns))


def find_jobs(root: Path, only: str | None, names: set[str] | None = None, within: list[str] | None = None) -> tuple[list[Job], list[str]]:
    jobs: list[Job] = []
    notes: list[str] = []
    versions: dict[tuple[Path, str, str], list[tuple[Path, Name, dict]]] = {}
    seen: set[str] = set()
    folders = search_folders(root, within)
    if within and not folders:
        notes.append(f"no folder under {root} matches {', '.join(within)}")
    for path in sorted(p for folder in folders for p in folder.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in VIDEO_EXTENSIONS or is_variant(path):
            continue
        if names is not None:
            if path.name.lower() not in names:
                continue  # only the files asked for (and nothing is read from the rest)
            seen.add(path.name.lower())
        if ".old." in path.name.lower() or path.stem.lower().endswith(".old"):
            continue  # an original already set aside
        info = probe(path)
        if info is None:
            notes.append(f"{path}: ffprobe couldn't read it (skipped)")
            continue
        if not is_mpeg4_part2(info):
            continue
        if is_extra(path):
            if only == "movies":
                continue
            stem, ext = os.path.splitext(path.name)
            old = path.with_name(f"{stem}.old{ext}")
            if old.exists():
                notes.append(f"{path}: \"{old.name}\" is already there (skipped)")
                continue
            jobs.append(Job("extra", path.parent, [path], f"{stem}.mp4", [(path, old.name)], info, info["duration"]))
        else:
            if only == "extras":
                continue
            name = Name.parse(path.name)
            if name.label and name.label.lower().endswith(OLD_LABEL_WORD.lower()):
                continue  # an original already set aside ("480p MPEG-4") beside its H.264 copy
            v = info["video"] or {}
            label = name.label or label_for_height(int(v.get("width") or 0), int(v.get("height") or 0))
            key = (path.parent, " - ".join(name.segments).lower(), label.lower())
            versions.setdefault(key, []).append((path, name, info))

    for (folder, _, label), files in versions.items():
        files.sort(key=lambda f: f[1].part or 0)
        first_name = files[0][1]
        # The plain label (as written in the name, else from the picture) goes to the new file; the originals become "<label> MPEG-4".
        written = first_name.label or label_for_height(int((files[0][2]["video"] or {}).get("width") or 0), int((files[0][2]["video"] or {}).get("height") or 0))
        output_name = first_name.build(written, None, ".mp4")
        old_label = f"{written} {OLD_LABEL_WORD}"
        if (folder / output_name).exists():
            notes.append(f"{folder / output_name}: already there; its MPEG-4 originals are left as they are")
            continue
        renames: list[tuple[Path, str]] = []
        for path, name, _ in files:
            new = name.build(old_label, name.part)
            renames.append((path, new))
            # Its ".aac.mp4" copy (Roam's browser-friendly audio copy), however it was named, follows it.
            for copy in (path.with_name(variant_name(path.name)), *_loose_copies(path, name)):
                if copy.exists():
                    renames.append((copy, variant_name(new)))
                    break
        clash = [n for _, n in renames if (folder / n).exists()]
        if clash:
            notes.append(f"{folder}: can't rename to {clash[0]!r}, it is already there (skipped)")
            continue
        duration = sum(i["duration"] for _, _, i in files)
        jobs.append(Job("version", folder, [p for p, _, _ in files], output_name, renames, files[0][2], duration))
    for missing in sorted((names or set()) - seen):
        notes.append(f"{missing!r} wasn't found under {', '.join(str(f) for f in folders) or root}")
    jobs.sort(key=lambda j: (j.kind, str(j.inputs[0])))
    return jobs, notes


def _loose_copies(path: Path, name: Name) -> list[Path]:
    """The ".aac.mp4" copy of a part named the older way: "Onward (2020) - 480p-pt1.aac.mp4" for "Onward (2020) - 480p - pt1.mp4"."""
    if name.part is None or not name.label:
        return []
    base = " - ".join([*name.segments, name.label])
    return [path.with_name(f"{base}-pt{name.part}{VARIANT_SUFFIX}{name.ext}")]


def encode(job: Job, out: Path, workdir: Path, crf: int, preset: str) -> None:
    if len(job.inputs) == 1:
        input_args = ["-i", str(job.inputs[0])]
    else:
        listing = workdir / "parts.txt"
        # Forward slashes: ffmpeg reads this list the same way on Windows ("B:/Box/...") as anywhere else.
        listing.write_text("".join("file '" + p.resolve().as_posix().replace("'", "'\\''") + "'\n" for p in job.inputs), encoding="utf-8")
        input_args = ["-f", "concat", "-safe", "0", "-i", str(listing)]
    audio = (job.info or {}).get("audio") or {}
    channels = min(int(audio.get("channels") or 2), 6)
    audio_args = ["-c:a", "aac", "-ac", str(channels), "-b:a", "384k" if channels > 2 else "160k"] if audio else []
    argv = [
        "ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-stats",
        *input_args,
        "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
        "-c:v", "libx264", "-preset", preset, "-crf", str(crf), "-profile:v", "high",
        *audio_args,
        "-movflags", "+faststart",
        str(out),
    ]
    result = subprocess.run(argv)
    if result.returncode != 0:
        raise RuntimeError(f"ffmpeg exited {result.returncode}")


def check_output(job: Job, out: Path) -> None:
    info = probe(out)
    if not info or (info["video"] or {}).get("codec_name") != "h264":
        raise RuntimeError("the new file didn't come out as H.264")
    if job.duration and abs(info["duration"] - job.duration) > max(5.0, job.duration * 0.01):
        raise RuntimeError(f"the new file is {info['duration']:.0f}s long, the original {job.duration:.0f}s")


def run(job: Job, tmp_root: Path, crf: int, preset: str) -> None:
    with tempfile.TemporaryDirectory(prefix="roam-reencode-", dir=tmp_root) as d:
        workdir = Path(d)
        out = workdir / "out.mp4"
        encode(job, out, workdir, crf, preset)
        check_output(job, out)
        size = out.stat().st_size
        if size > BOX_MAX_BYTES:
            print(f"   note: the new file is {size / 1024**3:.2f} GB, over Box's usual 1.9 GB limit (use a higher --crf)")
        done: list[tuple[Path, Path]] = []
        try:
            for original, new_name in job.renames:
                target = original.with_name(new_name)
                original.rename(target)
                done.append((target, original))
            shutil.move(str(out), str(job.folder / job.output_name))
        except Exception:
            # Anything renamed gets its old name back, so the folder is as it was.
            for target, original in reversed(done):
                try:
                    target.rename(original)
                except OSError:
                    print(f"   couldn't rename {target.name!r} back to {original.name!r}", file=sys.stderr)
            raise


def main() -> int:
    ap = argparse.ArgumentParser(description="Re-encode MPEG-4 Part 2 videos to H.264/AAC for Roam (see the top of this file).")
    ap.add_argument("folder", type=Path)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only", choices=["movies", "extras"])
    ap.add_argument("--limit", type=int)
    ap.add_argument("--crf", type=int, default=20)
    ap.add_argument("--preset", default="medium")
    ap.add_argument("--tmp", type=Path, default=Path(tempfile.gettempdir()))
    ap.add_argument("--in", dest="within", action="append", metavar="FOLDER", help='only look in the subfolders of FOLDER with this name (wildcards allowed, e.g. "Mulan (1998)*"); repeat for more. Much quicker than searching every movie.')
    ap.add_argument("--name", action="append", metavar="FILE_NAME", help="only this file (by name, anywhere under the folder); repeat for more. Give every part of a split version together.")
    a = ap.parse_args()
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            print(f"{tool} isn't installed (Ubuntu/WSL: sudo apt install ffmpeg)", file=sys.stderr)
            return 2
    if not a.folder.is_dir():
        print(f"{a.folder} isn't a folder", file=sys.stderr)
        return 2
    if not 10 <= a.crf <= 40:
        print("--crf must be from 10 to 40", file=sys.stderr)
        return 2

    print(f"Looking for MPEG-4 Part 2 videos under {a.folder} ...")
    jobs, notes = find_jobs(a.folder, a.only, {n.lower() for n in a.name} if a.name else None, a.within)
    for n in notes:
        print(f"[note] {n}")
    if a.limit is not None:
        jobs = jobs[: a.limit]
    print(f"{'Dry run: ' if a.dry_run else ''}{len(jobs)} to re-encode")

    done = failed = 0
    for job in jobs:
        what = ", ".join(f"rename {o.name!r} -> {n!r}" for o, n in job.renames)
        if a.dry_run:
            print(f"[would] {job.label}\n        make {job.output_name!r}; {what}")
            continue
        print(f"[work] {job.label} -> {job.output_name}")
        try:
            run(job, a.tmp, a.crf, a.preset)
            done += 1
            print(f"[done] {job.output_name}")
        except Exception as err:  # noqa: BLE001 - one failure never stops the rest
            failed += 1
            print(f"[failed] {job.label}: {err}", file=sys.stderr)
    if not a.dry_run:
        print(f"\nRe-encoded {done}, failed {failed}. Now scan the libraries in Roam so it picks up the new files.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
