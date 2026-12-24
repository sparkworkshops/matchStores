import type { Config, Context } from "@netlify/functions";
import { readImage } from "../lib/storage.mts";

/* serves drink photos the admin uploaded; each key is unique, so browsers may keep them forever */
export default async (req: Request, ctx: Context) => {
  const key = ctx.params.key;
  if (!/^[a-z0-9-]{8,80}$/.test(key || "")) return new Response("Not found", { status: 404 });
  const entry = await readImage(key);
  if (entry === null) return new Response("Not found", { status: 404 });
  return new Response(entry.body, {
    headers: {
      "content-type": entry.type,
      "cache-control": "public, max-age=31536000, immutable",
      /* Netlify keeps a copy too, so storage is only asked once per photo and not once per customer */
      "netlify-cdn-cache-control": "public, durable, max-age=31536000, immutable",
    },
  });
};

export const config: Config = { path: "/img/:key", method: "GET" };
