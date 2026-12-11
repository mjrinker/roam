"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Rss, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Admin only: follow a podcast by its feed address. Its episodes play from the publisher; nothing is added to the storage. */
export function AddFeedForm({ serverId, libraryId }: { serverId: string; libraryId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch(`/api/libraries/${libraryId}/podcast-feeds`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : "Couldn't add that feed.");
      const count = body.episodes === 1 ? "1 episode" : `${body.episodes} episodes`;
      toast.success(typeof body.joined === "string" ? `Joined to ${body.joined}, your files included: ${count} in all.` : `Added, with ${count}.`);
      router.push(`/s/${serverId}/podcast/${body.podcastId}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)} className="gap-2 rounded-xl">
        <Rss className="size-4" /> Add a feed
      </Button>
    );
  }
  return (
    <form onSubmit={add} className="flex w-full max-w-xl flex-wrap items-center gap-2">
      <Input type="url" required autoFocus placeholder="https://feeds.example.com/podcast.xml" value={url} onChange={(e) => setUrl(e.target.value)} className="h-10 min-w-0 flex-1 rounded-xl" aria-label="Podcast feed address" />
      <Button type="submit" disabled={busy || !url.trim()} className="h-10 gap-2 rounded-xl">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />} Add
      </Button>
      <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={busy} className="h-10 rounded-xl">
        Cancel
      </Button>
      <p className="w-full text-xs text-muted-foreground">The feed is read from its publisher now and when the library scans; its episodes play from there.</p>
    </form>
  );
}

/** Admin only: stop following a feed podcast, or (keepsFiles) a folder podcast's feed. */
export function RemoveFeedButton({ serverId, libraryId, podcastId, name, keepsFiles = false }: { serverId: string; libraryId: string; podcastId: string; name: string; keepsFiles?: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  async function remove() {
    const ask = keepsFiles
      ? `Stop following ${name}'s feed? The episodes played from the feed, and everyone's place in them, will be removed. Your own files stay.`
      : `Stop following ${name}? Its episodes, and everyone's place in them, will be removed.`;
    if (!window.confirm(ask)) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/podcasts/${podcastId}`, { method: "DELETE" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof body.error === "string" ? body.error : "Couldn't remove it.");
      toast.success(`Stopped following ${name}${keepsFiles ? "'s feed" : ""}.`);
      if (keepsFiles) router.refresh();
      else router.push(`/s/${serverId}/library/${libraryId}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Button variant="ghost" onClick={remove} disabled={busy} className="h-12 gap-2 rounded-xl px-3 text-sm text-muted-foreground hover:text-destructive">
      {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Unsubscribe
    </Button>
  );
}
