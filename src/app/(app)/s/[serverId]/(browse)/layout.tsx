import Link from "next/link";
import { accountLabel } from "@/lib/auth/guests";
import { asc, eq, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { libraries, servers } from "@/lib/db/schema";
import { requireServerMember } from "@/lib/auth/guards";
import { libraryActor, libraryVisible } from "@/lib/content/library-access";
import { listServerMemberships } from "@/lib/auth/servers";
import { MiniPlayer } from "@/components/audio/mini-player";
import { PlayerBarSpacer } from "@/components/player/floating-video-bar";
import { PlayerErrorBoundary } from "@/components/audio/player-error-boundary";
import { AppSidebar, type SidebarLibrary, type SidebarServer } from "@/components/shell/app-sidebar";
import { PullToRefresh } from "@/components/shell/pull-to-refresh";
import { ShellProvider } from "@/components/shell/shell-context";
import { TopBar } from "@/components/shell/top-bar";
import { RememberServer } from "@/components/shell/remember-server";
import { DemoBanner } from "@/components/shell/demo-banner";
import { TmdbAttribution } from "@/components/shell/tmdb-attribution";

/** The browsing chrome: persistent sidebar (a drawer on mobile) + top bar with search and account menu. */
export default async function BrowseLayout({
  children,
  params,
}: LayoutProps<"/s/[serverId]">) {
  const { serverId } = await params;
  const { profile, viewer, role } = await requireServerMember(serverId);

  const memberships = await listServerMemberships(profile.id);
  // With two or more servers the sidebar lists every server's libraries (each as that server's member sees them); else only this one's.
  const sidebarServers = memberships.length > 1 ? memberships : memberships.filter((m) => m.serverId === serverId);
  const actors = sidebarServers.length > 0 ? sidebarServers.map((m) => libraryActor({ profile, role: m.role }, m.serverId)) : [libraryActor({ profile, role }, serverId)];
  const [visibleLibraries, [serverRow]] = await Promise.all([
    db
      .select({ id: libraries.id, name: libraries.name, kind: libraries.kind, serverId: libraries.serverId })
      .from(libraries)
      .where(or(...actors.map((actor) => libraryVisible(db, actor))))
      .orderBy(asc(libraries.name)),
    db.select({ isDemo: servers.isDemo }).from(servers).where(eq(servers.id, serverId)).limit(1),
  ]);
  const librariesOf = (id: string): SidebarLibrary[] =>
    visibleLibraries.filter((l) => l.serverId === id).map(({ id: libId, name, kind }) => ({ id: libId, name, kind }));
  const serverLibraries = librariesOf(serverId);
  const allServers: SidebarServer[] | undefined =
    memberships.length > 1
      ? [...memberships]
          .sort((a, b) => a.serverName.localeCompare(b.serverName))
          .map((m) => ({
            serverId: m.serverId,
            serverName: m.serverName,
            isAdmin: m.role === "admin",
            needsReauth: m.role === "admin" && m.boxAuthStatus === "needs_reauth",
            libraries: librariesOf(m.serverId),
          }))
      : undefined;
  const current = memberships.find((m) => m.serverId === serverId);

  return (
    <ShellProvider>
      <RememberServer serverId={serverId} />
      <PullToRefresh />
      <div className="flex min-h-dvh">
        <AppSidebar
          serverId={serverId}
          serverName={current?.serverName ?? "Server"}
          libraries={serverLibraries}
          memberships={memberships}
          isAdmin={role === "admin"}
          isPlatformAdmin={profile.isPlatformAdmin}
          servers={allServers}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          {serverRow?.isDemo && <DemoBanner serverId={serverId} />}
          <TopBar
            serverId={serverId}
            email={accountLabel(profile)}
            profileName={viewer.name}
            avatarKey={viewer.avatarKey}
            isAdmin={role === "admin" && viewer.role !== "limited"}
          />
          <main className="flex-1">{children}</main>
          <footer className="flex flex-col items-center gap-4 px-4 py-8">
            <span className="flex gap-4 text-xs text-muted-foreground/80">
              <Link href="/help" className="underline-offset-2 hover:text-foreground hover:underline">
                Help
              </Link>
              <Link href={`/s/${serverId}/feedback`} className="underline-offset-2 hover:text-foreground hover:underline">
                Feedback
              </Link>
            </span>
            <TmdbAttribution creditsHref={serverRow?.isDemo ? `/s/${serverId}/credits` : undefined} />
          </footer>
          <PlayerErrorBoundary>
            <MiniPlayer serverId={serverId} />
          </PlayerErrorBoundary>
          <PlayerBarSpacer />
        </div>
      </div>
    </ShellProvider>
  );
}
