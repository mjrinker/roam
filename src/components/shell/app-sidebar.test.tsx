import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({ usePathname: () => "/s/srv-b/library/lib-b1" }));

import { AppSidebar, type SidebarServer } from "./app-sidebar";
import { ShellProvider } from "./shell-context";

const memberships = [
  { serverId: "srv-a", serverName: "Alpha", role: "admin" as const, boxAuthStatus: "needs_reauth" as const },
  { serverId: "srv-b", serverName: "Beta", role: "viewer" as const, boxAuthStatus: "connected" as const },
];
const servers: SidebarServer[] = [
  { serverId: "srv-a", serverName: "Alpha", isAdmin: true, needsReauth: true, libraries: [{ id: "lib-a1", name: "Movies", kind: "movies" }] },
  { serverId: "srv-b", serverName: "Beta", isAdmin: false, needsReauth: false, libraries: [{ id: "lib-b1", name: "Shows", kind: "shows" }, { id: "lib-b2", name: "Music", kind: "music" }] },
];
const render = (props: Partial<Parameters<typeof AppSidebar>[0]>) =>
  renderToStaticMarkup(
    <ShellProvider>
      <AppSidebar serverId="srv-b" serverName="Beta" libraries={servers[1].libraries} memberships={memberships} isAdmin={false} {...props} />
    </ShellProvider>
  );

describe("AppSidebar with several servers", () => {
  const html = render({ servers });
  it("shows every server as a section of its own libraries, linking into that server", () => {
    expect(html).toContain('aria-label="Alpha"');
    expect(html).toContain('aria-label="Beta"');
    expect(html).toContain('href="/s/srv-a/library/lib-a1"');
    expect(html).toContain('href="/s/srv-b/library/lib-b1"');
    expect(html).toContain('href="/s/srv-b/library/lib-b2"');
    expect(html).not.toContain("Switch server");
  });
  it("marks the library being viewed, and gives settings only for servers the account runs", () => {
    expect(html).toMatch(/aria-current="page"[^>]*href="\/s\/srv-b\/library\/lib-b1"/);
    expect(html).toContain('href="/s/srv-a/admin"');
    expect(html).not.toContain('href="/s/srv-b/admin"');
    expect(html).toContain("Storage needs signing in again");
    expect(html).toContain('href="/servers"');
  });
  it("keeps the general links on the server being viewed", () => {
    expect(html).toContain('href="/s/srv-b/playlists"');
    expect(html).not.toContain('href="/s/srv-a/playlists"');
  });
});

describe("AppSidebar with one server", () => {
  it("keeps the switcher and the plain library list", () => {
    const html = render({ servers: [servers[1]], memberships: [memberships[1]] });
    expect(html).toContain("Switch server");
    expect(html).toContain("Libraries");
    expect(html).toContain('href="/s/srv-b/library/lib-b1"');
    expect(html).not.toContain('aria-label="Beta"');
  });
});
