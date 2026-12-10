import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/components/ui/data-saver-context", () => ({ useDataSaver: () => false }));
import { Artwork } from "./artwork";

const render = (src: string) => renderToStaticMarkup(<Artwork src={src} alt="" width={100} height={100} />);

describe("drawing a title's picture", () => {
  it("optimizes pictures from the known hosts, and loads any other site's (a podcast feed's) as it is", () => {
    expect(render("https://is1-ssl.mzstatic.com/image/thumb/a/600x600bb.jpg")).toContain("/_next/image?url=");
    expect(render("https://image.tmdb.org/t/p/w500/x.jpg")).toContain("/_next/image?url=");
    expect(render("https://cdn.somepodcast.example/art.jpg")).toContain('src="https://cdn.somepodcast.example/art.jpg"');
    expect(render("/api/podcasts/p1/artwork?v=1")).toContain('src="/api/podcasts/p1/artwork?v=1"');
  });
});
