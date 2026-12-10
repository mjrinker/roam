import { NextResponse } from "next/server";
import { z } from "zod";
import { isValidSpeed } from "@/lib/player/speed";
import { podcastMember } from "@/lib/podcasts/access";
import { savePodcastPrefs } from "@/lib/podcasts/prefs";

const body = z
  .object({
    speed: z.number().refine(isValidSpeed).nullable().optional(),
    oldestFirst: z.boolean().optional(),
  })
  .strict();

const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404 });

/** Saves this profile's choices for a podcast (seen only through podcastMember: library access and the age limit): its speed (null: the library's), and its list order. */
export async function PUT(request: Request, ctx: RouteContext<"/api/podcasts/[id]/prefs">) {
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return notFound();
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  const who = await podcastMember(id);
  if (!who) return notFound();
  await savePodcastPrefs(who.member.viewer.id, id, parsed.data);
  return NextResponse.json({ ok: true });
}
