/**
 * When a podcast episode came out, from what a file or feed says. Pure.
 *
 * A date with no time ("2024-03-05", an ID3 TDRL frame, a date in a file name) is taken as noon UTC that day, so it shows as that day in
 * every time zone a listener is likely to be in.
 */
import { parseEpisodeAirDate } from "@/lib/scan/conventions";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** A release date from a tag's text ("2024-03-05", "2024-03-05T09:30:00Z"); null for a year alone, or anything else. */
export function releaseDateFromTag(text: string | null | undefined): Date | null {
  const m = DATE_RE.exec((text ?? "").trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, zone] = m;
  if (Number(y) < 1990 || Number(y) > 2100 || Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  if (h === undefined) return validDay(`${y}-${mo}-${d}T12:00:00Z`, y, mo, d);
  const offset = !zone ? "Z" : zone.toUpperCase() === "Z" ? "Z" : zone.includes(":") ? zone : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const at = new Date(`${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}${offset}`);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** A release date from a file name that carries one ("2024-03-05 - Episode.mp3", "Show 05.03.2024.mp3"), or null. */
export function releaseDateFromFileName(fileName: string): Date | null {
  const day = parseEpisodeAirDate(fileName);
  return day ? releaseDateFromTag(day) : null;
}

/** "2024-02-30" is not a day: a date that rolls over into another is refused. */
function validDay(iso: string, y: string, mo: string, d: string): Date | null {
  const at = new Date(iso);
  return at.getUTCFullYear() === Number(y) && at.getUTCMonth() + 1 === Number(mo) && at.getUTCDate() === Number(d) ? at : null;
}
