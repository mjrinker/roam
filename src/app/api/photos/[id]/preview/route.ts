import { authorizePhotoFile, previewResponse } from "@/lib/photos/serve";

export const maxDuration = 30;

/** A photo shown large (see previewResponse). Same gate as every photo route. */
export async function GET(_request: Request, ctx: RouteContext<"/api/photos/[id]/preview">) {
  const { id } = await ctx.params;
  const auth = await authorizePhotoFile(id, ["photo"], { bucket: "photo_preview", max: 600 });
  if (!auth.ok) return auth.response;
  return previewResponse(auth.file);
}
