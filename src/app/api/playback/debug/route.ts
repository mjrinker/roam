import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeOwner } from "@/lib/auth/resolve-server";
import { db } from "@/lib/db/client";
import { playerDebugLogs } from "@/lib/db/schema";
import { json, notFound, readJson, uuid } from "@/lib/ownership/http";

const MAX_EVENTS = 300;
const event = z.record(z.string().max(40), z.union([z.string().max(200), z.number(), z.boolean(), z.null()]));
const body = z
  .object({
    ownerKind: z.enum(["title", "episode", "extra"]),
    ownerId: uuid,
    reason: z.enum(["stall", "leave", "error"]),
    events: z.array(event).max(MAX_EVENTS),
  })
  .strict();

/**
 * What a server admin's video player saw when playback didn't get going, or when it was left: kept so the cause of a video that won't
 * play on some device can be read afterwards. Only for admins of the server the video is on; anyone else's is quietly dropped.
 */
export async function POST(request: Request) {
  const data = await readJson(request, body);
  if (data instanceof NextResponse) return data;
  const auth = await authorizeOwner(data.ownerKind, data.ownerId);
  if (!auth.ok) return notFound();
  if (auth.member.role !== "admin") return new NextResponse(null, { status: 204 });
  await db.insert(playerDebugLogs).values({
    accountId: auth.member.profile.id,
    ownerKind: data.ownerKind,
    ownerId: data.ownerId,
    reason: data.reason,
    userAgent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
    events: data.events,
  });
  return json({ ok: true });
}
