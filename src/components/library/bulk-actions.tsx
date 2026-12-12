"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CloudDownload, ListPlus, Loader2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NameDialog } from "@/components/playlists/name-dialog";
import { playlistApi } from "@/components/playlists/playlist-api";
import { pickOption, qualityChoices, summarizeBulk, type QualityTarget } from "@/lib/offline/bulk-choice";
import { formatBytes } from "@/lib/offline/format";
import { startDownload } from "@/lib/offline/manager";
import type { DownloadOptions } from "@/lib/offline/options";
import { offlineStorageSupported, storageUsage } from "@/lib/offline/storage";
import { useDownloads } from "@/lib/offline/use-downloads";

/** "Add selected to playlist": pick one of the playlists this profile can edit (or start a new one) and everything selected goes in, in order. */
export function BulkPlaylistMenu({ serverId, resolve, count, disabled }: { serverId: string; resolve: () => Promise<string[]>; count: number; disabled?: boolean }) {
  const [playlists, setPlaylists] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState(false);

  async function load() {
    setError(null);
    const res = await playlistApi.editable(serverId);
    if (res.ok) setPlaylists(res.data.playlists);
    else setError(res.error);
  }

  async function addTo(id: string, name: string): Promise<string | null> {
    setBusy(true);
    let titleIds: string[];
    try {
      titleIds = await resolve();
    } catch {
      setBusy(false);
      return "Couldn't work out what was selected.";
    }
    // The server takes at most 500 at a time; a bigger selection goes in several rounds, in order.
    let added = 0;
    let alreadyThere = 0;
    let unavailable = 0;
    for (let i = 0; i < titleIds.length; i += 500) {
      const res = await playlistApi.addTitles(id, titleIds.slice(i, i + 500));
      if (!res.ok) {
        setBusy(false);
        return added > 0 ? `${res.error} (${added} were added before it stopped.)` : res.error;
      }
      added += res.data.added;
      alreadyThere += res.data.alreadyThere;
      unavailable += res.data.unavailable;
    }
    setBusy(false);
    const extra = [alreadyThere ? `${alreadyThere} already there` : null, unavailable ? `${unavailable} couldn't be added` : null].filter(Boolean).join(", ");
    toast.success(`Added ${added} to "${name}"${extra ? ` (${extra})` : ""}.`);
    return null;
  }

  async function createAndAdd(name: string): Promise<string | null> {
    const created = await playlistApi.create(serverId, name);
    if (!created.ok) return created.error;
    return addTo(created.data.id, created.data.name);
  }

  return (
    <>
      <DropdownMenu onOpenChange={(open) => open && void load()}>
        <DropdownMenuTrigger render={<Button variant="secondary" disabled={disabled || busy} className="h-10 gap-2 rounded-xl" />}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ListPlus className="size-4" />} Add to playlist
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-h-80 min-w-56 overflow-y-auto">
          {playlists === null && !error && <DropdownMenuItem disabled>Loading…</DropdownMenuItem>}
          {error && <DropdownMenuItem disabled>{error}</DropdownMenuItem>}
          {playlists?.length === 0 && <DropdownMenuItem disabled>No playlists yet</DropdownMenuItem>}
          {playlists?.map((p) => (
            <DropdownMenuItem key={p.id} onClick={() => void addTo(p.id, p.name).then((e) => e && toast.error(e))}>
              <span className="truncate">{p.name}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => setNaming(true)}>
            <Plus className="size-4" /> New playlist…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {naming && <NameDialog open onOpenChange={setNaming} title="New playlist" description={`${count.toLocaleString()} selected will go in. It stays private to you until you share it.`} submitLabel="Create and add" onSubmit={createAndAdd} />}
    </>
  );
}

/** "Download selected": shows what the selection comes to (a show counts as its episodes), lets you choose a resolution for all, then saves them one after another. */
export function BulkDownloadButton({ serverId, resolve, count, disabled }: { serverId: string; resolve: () => Promise<string[]>; count: number; disabled?: boolean }) {
  const supported = useSyncExternalStore(() => () => undefined, offlineStorageSupported, () => false);
  const [open, setOpen] = useState(false);
  if (!supported) return null;
  return (
    <>
      <Button type="button" variant="secondary" disabled={disabled} onClick={() => setOpen(true)} className="h-10 gap-2 rounded-xl">
        <CloudDownload className="size-4" /> Download
      </Button>
      {open && <BulkDownloadDialog serverId={serverId} load={() => loadSelection(resolve)} heading={`Download ${count.toLocaleString()} selected`} onClose={() => setOpen(false)} />}
    </>
  );
}

export type BulkLoaded = { items: DownloadOptions[]; skipped: number; truncated: boolean };

/** Asks the server about everything in a bundle of requests (it answers for 300 at a time), putting the answers together in order. */
export async function loadBulk(bodies: object[]): Promise<BulkLoaded> {
  const all: BulkLoaded = { items: [], skipped: 0, truncated: false };
  for (const body of bodies) {
    const res = await fetch("/api/download/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!res.ok) {
      const b = await res.json().catch(() => ({}));
      throw new Error(typeof b.error === "string" ? b.error : "Couldn't load the download choices.");
    }
    const part = (await res.json()) as BulkLoaded;
    all.items.push(...part.items);
    all.skipped += part.skipped;
    all.truncated ||= part.truncated;
  }
  return all;
}

async function loadSelection(resolve: () => Promise<string[]>): Promise<BulkLoaded> {
  const ids = await resolve();
  const bodies: object[] = [];
  for (let i = 0; i < ids.length; i += 300) bodies.push({ titleIds: ids.slice(i, i + 300) });
  return loadBulk(bodies);
}

/**
 * Downloading many items at once: what they come to, a resolution for all, then each saved one after another. Items already on this
 * device are left out. `onLoaded` hears what was found (everything, the items already here included), `onStarted` that downloading began.
 */
export function BulkDownloadDialog({
  serverId,
  load,
  heading,
  description = "Saved on this device, to watch and listen without a connection.",
  onLoaded,
  onStarted,
  onClose,
}: {
  serverId: string;
  load: () => Promise<BulkLoaded>;
  heading: string;
  description?: string;
  onLoaded?: (loaded: BulkLoaded) => void;
  /** Called with everything found (the items already here included) when Download is pressed, or "Keep" when all of it is here already. */
  onStarted?: (loaded: BulkLoaded) => void | Promise<void>;
  onClose: () => void;
}) {
  const [found, setFound] = useState<BulkLoaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<string>("best");
  const [space, setSpace] = useState<{ usage: number; quota: number } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const have = useDownloads();
  // What there was to download when the dialog opened is what it works on, however the page behind it re-renders.
  const loadOnce = useRef(load);
  const onLoadedOnce = useRef(onLoaded);

  useEffect(() => {
    let cancelled = false;
    loadOnce
      .current()
      .then((d) => {
        if (cancelled) return;
        setFound(d);
        onLoadedOnce.current?.(d);
      })
      .catch((e: Error) => !cancelled && setError(e.message || "Couldn't reach the server."));
    storageUsage().then((s) => !cancelled && setSpace(s));
    return () => {
      cancelled = true;
    };
  }, []);

  // Anything already saved here (in any version) isn't downloaded again.
  const onDevice = useMemo(() => new Set(have.filter((r) => r.status === "complete").map((r) => `${r.kind}:${r.ownerKind}:${r.ownerId}`)), [have]);
  const data = useMemo(() => (found ? { ...found, items: found.items.filter((i) => !onDevice.has(`${i.kind}:${i.ownerKind}:${i.ownerId}`)) } : null), [found, onDevice]);
  const already = found && data ? found.items.length - data.items.length : 0;
  const target: QualityTarget = choice === "best" ? { kind: "best" } : choice === "smallest" ? { kind: "smallest" } : { kind: "height", height: Number(choice) };
  const choices = useMemo(() => (data ? qualityChoices(data.items) : []), [data]);
  const summary = data ? summarizeBulk(data.items, target) : null;
  const tooBig = !!(space && summary && summary.totalBytes > space.quota - space.usage);
  const episodes = data ? data.items.filter((i) => i.ownerKind === "episode").length : 0;

  async function begin() {
    if (!data || !found) return;
    await onStarted?.(found);
    let started = 0;
    let failed = 0;
    setProgress({ done: 0, total: data.items.length });
    for (const [i, item] of data.items.entries()) {
      const option = pickOption(item.options, target);
      if (option) {
        try {
          await startDownload(serverId, item, option);
          started++;
        } catch (e) {
          failed++;
          if ((e as Error).message?.includes("enough room")) {
            toast.error((e as Error).message);
            break;
          }
        }
      }
      setProgress({ done: i + 1, total: data.items.length });
    }
    setProgress(null);
    onClose();
    if (started > 0) toast.success(`Downloading ${started} ${started === 1 ? "item" : "items"}${failed ? ` (${failed} couldn't start)` : ""}. Follow them under Downloads.`);
    else if (failed > 0) toast.error("Couldn't start those downloads.");
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !progress && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {!data && !error && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" /> Checking what&apos;s available…
          </p>
        )}
        {data && summary && (
          <div className="flex flex-col gap-4">
            <p className="text-sm">
              {summary.count === 0
                ? already > 0
                  ? "Everything here is already on this device."
                  : "Nothing here can be downloaded."
                : `${summary.count} ${summary.count === 1 ? "item" : "items"}${episodes > 0 ? ` (including ${episodes} episode${episodes === 1 ? "" : "s"})` : ""} · ${formatBytes(summary.totalBytes)}${summary.unknownSizes ? ` and ${summary.unknownSizes} of unknown size` : ""}`}
            </p>
            {already > 0 && summary.count > 0 && <p className="text-xs text-muted-foreground">{already} {already === 1 ? "is" : "are"} already on this device.</p>}
            {choices.length > 0 && (
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="text-muted-foreground">Resolution (the closest available is used for each)</span>
                <select value={choice} onChange={(e) => setChoice(e.target.value)} disabled={!!progress} className="h-10 rounded-lg border border-input bg-transparent px-3 text-sm">
                  <option value="best">Best available</option>
                  {choices.map((c) => (
                    <option key={c.height} value={c.height}>
                      {c.name}
                    </option>
                  ))}
                  <option value="smallest">Smallest</option>
                </select>
              </label>
            )}
            {data.skipped > 0 && <p className="text-xs text-muted-foreground">{data.skipped} {data.skipped === 1 ? "item" : "items"} can&apos;t be downloaded and will be left out.</p>}
            {data.truncated && <p className="text-xs text-muted-foreground">That is a lot: only the first part is included. Download the rest in another go.</p>}
            {space && <p className={tooBig ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{tooBig ? "That is more than the room left on this device." : `About ${formatBytes(Math.max(0, space.quota - space.usage))} free to use on this device.`}</p>}
            {summary.count === 0 && already > 0 && onStarted && found && (
              <Button
                type="button"
                onClick={async () => {
                  await onStarted(found);
                  onClose();
                }}
                className="gap-2 rounded-xl"
              >
                <CloudDownload className="size-4" /> Keep on this device
              </Button>
            )}
            {summary.count > 0 && (
              <Button type="button" disabled={!!progress || tooBig} onClick={begin} className="gap-2 rounded-xl">
                {progress ? <Loader2 className="size-4 animate-spin" /> : <CloudDownload className="size-4" />}
                {progress ? `Starting ${progress.done} of ${progress.total}…` : "Download"}
              </Button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
