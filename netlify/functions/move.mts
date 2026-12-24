import { getStore, listStores } from "@netlify/blobs";
import type { Config } from "@netlify/functions";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { bucketName, clean, onSupabase, supabase, table } from "../lib/storage.mts";

/* Copies everything from Netlify Blobs to Supabase. Blobs is only read, never changed.

   POST /move-data with the header x-move-key: <MOVE_KEY>. It works for a few seconds, then answers with
   { done, next }: send { next } back to go on, until done is true.

   It can be run as often as needed. Run it once before DATA_STORE=supabase, and once more after, to bring what was
   saved in between. A row remembers which version of the blob it came from (blob_etag) until the app writes to it,
   so a later run updates rows the app hasn't touched and never overwrites one it has. Those are listed in "kept"
   if the blob changed too: the same record was saved in both places and someone should look at it.
   With MOVE_KEY unset the address answers 404. */
const BUDGET = 6000, BATCH = 25;
const hash = (s: string) => createHash("sha256").update(s).digest();
type Next = { store: string; after: string };

export default async (req: Request) => {
  const want = process.env.MOVE_KEY || "";
  if (want.length < 20 || !timingSafeEqual(hash(req.headers.get("x-move-key") || ""), hash(want))) return new Response("Not found", { status: 404 });
  const t0 = Date.now();
  const body: any = await req.json().catch(() => ({}));
  const from: Next = { store: String(body?.next?.store || ""), after: String(body?.next?.after || "") };
  const out = { done: false, next: null as Next | null, live: onSupabase() ? "supabase" : "blobs", copied: 0, same: 0, kept: [] as string[] };
  try {
    const names = (await listStores()).stores.sort().filter((n) => n >= from.store);
    for (const name of names) {
      const { blobs } = await getStore({ name, consistency: "strong" }).list();
      const todo = blobs.sort((a, b) => (a.key < b.key ? -1 : 1)).filter((b) => name !== from.store || b.key > from.after);
      for (let i = 0; i < todo.length; i += BATCH) {
        if (Date.now() - t0 > BUDGET) {
          out.next = i ? { store: name, after: todo[i - 1].key } : { store: name, after: name === from.store ? from.after : "" };
          return Response.json(out);
        }
        const part = todo.slice(i, i + BATCH);
        await (name === "images" ? copyImages(part, out) : copyRows(name, part, out));
      }
    }
    out.done = true;
    return Response.json(out);
  } catch (e: any) {
    console.error(e);
    return Response.json({ ...out, error: String(e?.message || e) }, { status: 500 });
  }
};

type Blob_ = { key: string; etag: string };
type Out = { copied: number; same: number; kept: string[] };

async function copyRows(name: string, blobs: Blob_[], out: Out) {
  const bucket = bucketName(name);
  const { data: had, error } = await table().select("key,blob_etag").eq("bucket", bucket).in("key", blobs.map((b) => b.key));
  if (error) throw error;
  const old = new Map(had.map((r: any) => [r.key as string, r.blob_etag as string | null]));
  const s = getStore({ name, consistency: "strong" });
  await Promise.all(blobs.map(async (b) => {
    const was = old.get(b.key);
    if (was === b.etag) { out.same++; return; }
    if (was === null) { out.kept.push(`${bucket}/${b.key}`); return; }
    const text = await s.get(b.key, { type: "text" });
    if (text === null) return;
    /* a few values are plain text (the cookie secret, the pulse); everything else is a JSON object */
    let data: unknown = text;
    try { const j = JSON.parse(text); if (j && typeof j === "object") data = j; } catch {}
    const row = { bucket, key: b.key, data: clean(data), etag: randomUUID(), blob_etag: b.etag, updated_at: new Date().toISOString() };
    /* both writes only work if the app hasn't written the row in the meantime */
    const q = was === undefined
      ? table().upsert(row, { onConflict: "bucket,key", ignoreDuplicates: true })
      : table().update(row).eq("bucket", bucket).eq("key", b.key).eq("blob_etag", was);
    const r = await q.select("key");
    if (r.error) throw new Error(`${bucket}/${b.key}: ${r.error.message}`);
    if (r.data.length) out.copied++; else out.kept.push(`${bucket}/${b.key}`);
  }));
}

/* a photo never changes once it's saved, so one that's already there is done */
async function copyImages(blobs: Blob_[], out: Out) {
  const files = supabase().storage.from("images");
  for (let i = 0; i < blobs.length; i += 5) {
    await Promise.all(blobs.slice(i, i + 5).map(async ({ key }) => {
      const { data: there } = await files.info(key);
      if (there) { out.same++; return; }
      const e = await getStore("images").getWithMetadata(key, { type: "arrayBuffer" });
      if (!e) return;
      const { error } = await files.upload(key, e.data, { contentType: String(e.metadata?.type || "image/jpeg") });
      if (error) throw new Error(`images/${key}: ${error.message}`);
      out.copied++;
    }));
  }
}

export const config: Config = { path: "/move-data", method: "POST" };
