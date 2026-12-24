import { getStore } from "@netlify/blobs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

/* Where the stores' data is kept. DATA_STORE=supabase uses the Supabase project in SUPABASE_URL (with
   SUPABASE_SECRET_KEY); anything else uses Netlify Blobs, as before. Both answer the same calls.
   The tables are made by supabase/migrations.
   DATA_SPACE: a second site using the same Supabase project sets its own name here (like "matchstores"), so the two
   sites' stores never mix. The first site leaves it unset. */
export type Cond = { onlyIfNew?: boolean; onlyIfMatch?: string };
export type Data = {
  get(key: string, o?: { type: "json" }): Promise<any>;
  getWithMetadata(key: string, o: { type: "json" }): Promise<{ data: any; etag?: string } | null>;
  set(key: string, value: string, c?: Cond): Promise<{ modified: boolean }>;
  setJSON(key: string, value: unknown, c?: Cond): Promise<{ modified: boolean }>;
  delete(key: string): Promise<void>;
  list(o: { prefix: string }): Promise<{ blobs: { key: string }[] }>;
  /* the records themselves, in key order (desc: last key first) */
  all(prefix: string, o?: { limit?: number; desc?: boolean }): Promise<any[]>;
};

const TABLE = "store_data";
export const onSupabase = () => process.env.DATA_STORE === "supabase";

let client: SupabaseClient | null = null;
export function supabase() {
  if (client) return client;
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
  /* never fall back to Blobs here: that would split the stores' data between two places */
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY are not set");
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (u: any, o: any) => fetch(u, { ...o, signal: o?.signal ?? AbortSignal.timeout(8000) }) },
  });
  return client;
}
export const table = () => supabase().from(TABLE);
export const bucketName = (name: string) => (process.env.DATA_SPACE ? `${process.env.DATA_SPACE}:${name}` : name);

/* jsonb can't hold the NUL character, so a customer's stray one is dropped instead of failing the order */
export const clean = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "string" ? x.replaceAll("\0", "") : x)));
/* every key that starts with the prefix sorts from the prefix up to here (keys are compared byte by byte) */
const after = (p: string) => p.slice(0, -1) + String.fromCharCode(p.charCodeAt(p.length - 1) + 1);

function supabaseStore(bucket: string): Data {
  const read = async (key: string) => {
    const { data, error } = await table().select("data,etag").eq("bucket", bucket).eq("key", key).maybeSingle();
    if (error) throw error;
    return data as { data: any; etag: string } | null;
  };
  const write = async (key: string, value: unknown, c: Cond = {}) => {
    const row = { bucket, key, data: clean(value), etag: randomUUID(), blob_etag: null, updated_at: new Date().toISOString() };
    const q = c.onlyIfMatch
      ? table().update(row).eq("bucket", bucket).eq("key", key).eq("etag", c.onlyIfMatch)
      : table().upsert(row, { onConflict: "bucket,key", ignoreDuplicates: c.onlyIfNew === true });
    const { data, error } = await q.select("key");
    if (error) throw error;
    return { modified: data.length > 0 };
  };
  /* the API answers at most 1000 rows at a time */
  const rows = async (cols: string, prefix: string, limit = Infinity, desc = false) => {
    const out: any[] = [];
    while (out.length < limit) {
      const n = Math.min(1000, limit - out.length);
      const { data, error } = await table().select(cols).eq("bucket", bucket).gte("key", prefix).lt("key", after(prefix))
        .order("key", { ascending: !desc }).range(out.length, out.length + n - 1);
      if (error) throw error;
      out.push(...data);
      if (data.length < n) break;
    }
    return out;
  };
  return {
    async get(key, o) {
      const r = await read(key);
      if (!r) return null;
      return o?.type === "json" || typeof r.data === "string" ? r.data : JSON.stringify(r.data);
    },
    getWithMetadata: read,
    set: write,
    setJSON: write,
    async delete(key) {
      const { error } = await table().delete().eq("bucket", bucket).eq("key", key);
      if (error) throw error;
    },
    list: async ({ prefix }) => ({ blobs: await rows("key", prefix) }),
    all: async (prefix, o) => (await rows("data", prefix, o?.limit, o?.desc)).map((r) => r.data),
  };
}

function blobStore(name: string): Data {
  const s = getStore({ name, consistency: "strong" });
  return {
    get: (key, o) => (o ? s.get(key, o) : s.get(key)),
    getWithMetadata: (key, o) => s.getWithMetadata(key, o),
    set: (key, value, c) => s.set(key, value, c as any),
    setJSON: (key, value, c) => s.setJSON(key, value, c as any),
    delete: (key) => s.delete(key),
    list: (o) => s.list(o),
    async all(prefix, o = {}) {
      const { blobs } = await s.list({ prefix });
      const keys = blobs.map((b) => b.key).sort();
      if (o.desc) keys.reverse();
      return (await Promise.all(keys.slice(0, o.limit).map((k) => s.get(k, { type: "json" })))).filter(Boolean);
    },
  };
}

export const dataStore = (name: string): Data => (onSupabase() ? supabaseStore(bucketName(name)) : blobStore(name));

/* ---------- photos ---------- */
export async function saveImage(key: string, body: ArrayBuffer, type: string) {
  if (!onSupabase()) { await getStore("images").set(key, body, { metadata: { type } }); return; }
  const { error } = await supabase().storage.from("images").upload(key, body, { contentType: type });
  if (error) throw error;
}
export async function readImage(key: string): Promise<{ body: ArrayBuffer; type: string } | null> {
  if (onSupabase()) {
    const { data } = await supabase().storage.from("images").download(key);
    if (data) return { body: await data.arrayBuffer(), type: data.type };
    /* not copied yet: it's still in Blobs */
  }
  const e = await getStore("images").getWithMetadata(key, { type: "arrayBuffer" });
  return e && { body: e.data, type: String(e.metadata?.type || "image/jpeg") };
}
