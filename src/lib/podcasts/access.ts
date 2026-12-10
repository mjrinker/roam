/** Who is asking about a podcast, and whether they may: the server member, and the scope the podcast readers take. */
import { eq } from "drizzle-orm";
import { getCurrentServerMember, type ServerMembership } from "@/lib/auth/guards";
import { libraryActor } from "@/lib/content/library-access";
import { db } from "@/lib/db/client";
import { libraries, podcasts } from "@/lib/db/schema";
import { podcastVisible, type Scope } from "./browse";

/** The signed-in member and their scope when they may see this podcast; null otherwise (no such podcast, not a member, hidden). */
export async function podcastMember(podcastId: string): Promise<{ member: ServerMembership; serverId: string; scope: Scope } | null> {
  const [row] = await db.select({ serverId: libraries.serverId }).from(podcasts).innerJoin(libraries, eq(libraries.id, podcasts.libraryId)).where(eq(podcasts.id, podcastId)).limit(1);
  if (!row) return null;
  const member = await getCurrentServerMember(row.serverId);
  if (!member) return null;
  const scope: Scope = { actor: libraryActor(member, row.serverId), viewer: member.viewer };
  return (await podcastVisible(db, { ...scope, podcastId })) ? { member, serverId: row.serverId, scope } : null;
}
