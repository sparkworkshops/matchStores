/* Reset a store owner's password. Runs only on this computer: nothing here is part of the website.
   Start it with start.bat (Windows) or: node reset.mjs     Needs Node 18 or newer, nothing to install.

   It talks straight to Supabase with the project's secret key. The key is asked for once and kept in a file in
   your user folder (.matcha-reset-key), never in this folder. */
import http from "node:http";
import { randomBytes, randomInt, randomUUID, scryptSync } from "node:crypto";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const SUPABASE = process.env.RESET_SUPABASE_URL || "https://pqxvseugkjelhfcoxkca.supabase.co";
const ADMIN = "https://matchstores.netlify.app/admin";
const PORT = Number(process.env.RESET_PORT || 4777);
const KEYFILE = process.env.RESET_KEYFILE || join(homedir(), ".matcha-reset-key");
/* only the page this program served knows this, so other websites open in the browser can't use it */
const PAGE = randomBytes(24).toString("hex");

const err = (code) => Object.assign(new Error(code), { code });
const readKey = () => { try { return readFileSync(KEYFILE, "utf8").trim(); } catch { return ""; } };

/* ---------- Supabase (table store_data, see supabase/migrations) ---------- */
async function db(key, query, init = {}) {
  /* new keys (sb_secret_…) go in apikey only; the older long ones (eyJ…) also as a bearer token */
  const headers = { apikey: key, "content-type": "application/json", ...(key.startsWith("eyJ") ? { authorization: `Bearer ${key}` } : {}), ...init.headers };
  let r;
  try { r = await fetch(`${SUPABASE}/rest/v1/store_data?${new URLSearchParams(query)}`, { ...init, headers, signal: AbortSignal.timeout(15000) }); }
  catch { throw err("net"); }
  if (r.status === 401 || r.status === 403) throw err("key");
  if (!r.ok) { console.error("Supabase:", r.status, await r.text()); throw err("server"); }
  return r.json();
}
const ID = /^(main|[a-f0-9]{12})$/;
/* the first store ("main") uses the plain names, the others end with their id */
const bucket = (name, id) => (id === "main" ? name : `${name}-${id}`);

/* every store: its username, name, link and saved WhatsApp number. The password hashes are not read here. */
async function stores(key) {
  const pages = async (query) => {
    const out = [];
    for (;;) {
      const rows = await db(key, { ...query, order: "bucket.asc,key.asc", offset: out.length, limit: 1000 });
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  };
  const [links, auth, brand, set] = await Promise.all([
    pages({ select: "key,slug:data->>slug", bucket: "eq.stores", key: "like.i/*" }),
    pages({ select: "bucket,user:data->>user", bucket: "like.admin*", key: "eq.auth" }),
    pages({ select: "bucket,name:data->>name,ar:data->>ar", bucket: "like.shop*", key: "eq.brand" }),
    pages({ select: "bucket,wa:data->>wa", bucket: "like.shop*", key: "eq.settings" }),
  ]);
  const slug = new Map(links.map((r) => [r.key.slice(2), r.slug])), by = (rows) => new Map(rows.map((r) => [r.bucket, r]));
  const b = by(brand), s = by(set);
  return auth.map((a) => {
    const id = a.bucket === "admin" ? "main" : a.bucket.slice(6), sb = bucket("shop", id);
    return { id, user: a.user, name: b.get(sb)?.ar || b.get(sb)?.name || "", slug: slug.get(id) || "", wa: s.get(sb)?.wa || "" };
  }).filter((x) => ID.test(x.id) && x.user);
}

/* no letters that look alike (0/o, 1/l/i) */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const tempPass = () => Array.from({ length: 10 }, () => LETTERS[randomInt(LETTERS.length)]).join("");

/* gives the store a new temporary password, the same way the website saves one (hashPass in api.mts) */
async function reset(key, id) {
  if (!ID.test(id)) throw err("missing");
  const at = { bucket: `eq.${bucket("admin", id)}`, key: "eq.auth" };
  const [row] = await db(key, { ...at, select: "data,etag" });
  if (!row) throw err("missing");
  const pass = tempPass(), salt = randomBytes(16).toString("hex");
  /* a higher ver logs out every device */
  const data = { ...row.data, salt, hash: scryptSync(pass, salt, 32).toString("hex"), ver: row.data.ver + 1 };
  const done = await db(key, { ...at, etag: `eq.${row.etag}`, select: "key" }, {
    method: "PATCH", headers: { prefer: "return=representation" },
    body: JSON.stringify({ data, etag: randomUUID(), blob_etag: null, updated_at: new Date().toISOString() }),
  });
  /* the owner changed something at the same moment: nothing was saved */
  if (!done.length) throw err("again");
  return { user: data.user, pass, admin: ADMIN };
}

/* ---------- the page ---------- */
const HTML = `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>استرجاع كلمة مرور</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:radial-gradient(#ffd9e5 2px,transparent 2.6px) 0 0/22px 22px,#fff8fa;color:#3a3631;font:700 16px/1.5 "Baloo Bhaijaan 2","Segoe UI",Tahoma,sans-serif;padding:32px 16px}
main{max-width:560px;margin:auto;background:#fff;border:3px solid #3a3631;border-radius:30px;box-shadow:6px 8px 0 #8cc152;padding:24px 20px}
h1{font-size:26px;margin:0 0 4px}p{margin:0 0 14px;color:#6f6a62}a{color:#b81f56}
input{width:100%;font:inherit;padding:10px 14px;border:2.5px solid #3a3631;border-radius:16px;background:#f3f9e9;min-height:48px;margin-bottom:12px}
button,.b{font:inherit;font-weight:900;cursor:pointer;border:2.5px solid #3a3631;border-radius:999px;background:#fff;color:#3a3631;padding:8px 18px;min-height:46px;display:inline-flex;align-items:center;text-decoration:none}
.p{background:#ff4f86;color:#fff}.w{background:#25d366;color:#10331c}button:disabled{opacity:.45}.k{border:0;background:none;text-decoration:underline;padding:4px;font-size:14px}
ul{list-style:none;margin:0 0 12px;padding:0;display:grid;gap:10px}li{border:2.5px solid #3a3631;border-radius:18px;padding:10px 14px;display:flex;gap:10px;align-items:center;justify-content:space-between}
li div{min-width:0;overflow-wrap:anywhere}small{display:block;color:#6f6a62}.e{color:#c01c50;min-height:1.5em;margin:0 0 8px}
.r{display:flex;gap:10px;flex-wrap:wrap}.box{background:#f3f9e9;border:2.5px solid #3a3631;border-radius:18px;padding:12px 14px;margin-bottom:14px}.box b{font:800 22px Consolas,monospace;user-select:all}
</style></head><body><main id="m"></main><script>
const PAGE="${PAGE}",m=document.getElementById("m"),q=s=>m.querySelector(s);
const esc=s=>String(s==null?"":s).replace(/[&<>"']/g,c=>"&#"+c.charCodeAt(0)+";");
const wa=p=>{let d=String(p||"").replace(/\\D/g,"");if(d.startsWith("00"))d=d.slice(2);if(d.length===10&&d.startsWith("05"))d="966"+d.slice(1);else if(d.length===9&&d.startsWith("5"))d="966"+d;return d.length>=10?d:""};
const MSG={net:"ما قدرنا نوصل لـ Supabase. شيك الإنترنت، وإذا المشروع موقّف شغّله من لوحة Supabase.",key:"المفتاح غلط أو ما له صلاحية. لازم يكون المفتاح السري (secret).",again:"صاحب المتجر غيّر شي بنفس اللحظة. ما تغيّر شي، جرّب مرة ثانية.",missing:"ما لقينا المتجر. حدّث القائمة."};
const say=e=>MSG[e.message]||"صار خطأ. جرّب مرة ثانية.";
async function api(p,b){let r;try{r=await fetch("/"+p,{method:"POST",headers:{"content-type":"application/json","x-page":PAGE},body:JSON.stringify(b||{})})}catch(e){throw new Error("off")}
 const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.error);return j}
MSG.off="البرنامج مسكّر. شغّل start.bat مرة ثانية.";
function askKey(msg){m.innerHTML='<h1>أول مرة بس</h1><p>الصق المفتاح السري من Supabase. ينحفظ في جهازك هذا فقط.</p><p><a target="_blank" rel="noopener" href="https://supabase.com/dashboard/project/pqxvseugkjelhfcoxkca/settings/api-keys">افتح صفحة المفاتيح في Supabase</a></p><form><input type="password" dir="ltr" autocomplete="off" placeholder="sb_secret_..."><p class="e" role="alert"></p><button class="p">حفظ</button></form>';
 q(".e").textContent=msg||"";q("input").focus();q("form").onsubmit=async e=>{e.preventDefault();const b=q("button");b.disabled=true;try{list((await api("key",{key:q("input").value.trim()})).stores)}catch(x){q(".e").textContent=say(x);b.disabled=false}}}
function list(all){m.innerHTML='<h1>استرجاع كلمة مرور</h1><p>اختر المتجر اللي نسى صاحبه كلمة المرور</p><input placeholder="ابحث بالاسم أو الرقم"><p class="e" role="alert"></p><ul></ul><div class="r"><button class="k" id="rl">حدّث القائمة</button><button class="k" id="fk">امسح المفتاح من جهازي</button></div>';
 const draw=()=>{const s=q("input").value.trim().toLowerCase(),v=all.filter(x=>[x.name,x.user,x.slug,x.wa].join(" ").toLowerCase().includes(s));
  q("ul").innerHTML=v.map(x=>'<li><div>'+esc(x.name||"متجر بدون اسم")+'<small>المستخدم: '+esc(x.user)+(x.slug?' · <bdi>/'+esc(x.slug)+'</bdi>':'')+'</small><small>'+(wa(x.wa)?'واتساب: <bdi>+'+esc(wa(x.wa))+'</bdi>':'ما حفظ رقم واتساب')+'</small></div><button data-id="'+esc(x.id)+'">اختر</button></li>').join("")||"<p>ما فيه متاجر</p>"};
 q("input").oninput=draw;draw();q("ul").onclick=e=>{const b=e.target.closest("[data-id]");if(b)pick(all.find(x=>x.id===b.dataset.id),all)};
 q("#rl").onclick=load;q("#fk").onclick=async()=>{try{await api("forget");askKey()}catch(x){q(".e").textContent=say(x)}}}
function pick(x,all){const n=wa(x.wa);m.innerHTML='<h1>'+esc(x.name||x.user)+'</h1><p>المستخدم: '+esc(x.user)+'</p><div class="box">'+(n?'تأكد إن الرسالة جتك من رقم المتجر: <bdi>+'+esc(n)+'</bdi>':'هذا المتجر ما حفظ رقم واتساب. تأكد إن اللي راسلك هو صاحبه.')+'</div><p>كلمة المرور القديمة توقف على طول، وكل الأجهزة تطلع من الحساب.</p><p class="e" role="alert"></p><div class="r"><button class="p" id="go">سوّ كلمة مرور مؤقتة</button><button id="bk">رجوع</button></div>';
 q("#bk").onclick=()=>list(all);q("#go").onclick=async()=>{q("#go").disabled=true;try{done(x,await api("reset",{id:x.id}),n)}catch(e){q(".e").textContent=say(e);q("#go").disabled=false}}}
function done(x,j,n){const t="هلا! هذي كلمة مرور مؤقتة لمتجرك:\\n"+j.pass+"\\nاسم المستخدم: "+j.user+"\\nادخل من هنا: "+j.admin+"\\nوبعد ما تدخل، غيّرها من صفحة «الحساب».";
 m.innerHTML='<h1>تم ✓</h1><div class="box">كلمة المرور المؤقتة<br><b dir="ltr">'+esc(j.pass)+'</b></div><p>ما راح تطلع لك مرة ثانية، فأرسلها قبل تسكّر الصفحة.</p><p class="e" role="status"></p><div class="r">'+(n?'<a class="b w" target="_blank" rel="noopener" href="https://wa.me/'+n+'?text='+encodeURIComponent(t)+'">أرسلها واتساب</a>':'')+'<button id="cp">انسخ الرسالة</button><button id="bk">رجوع للمتاجر</button></div>';
 q("#cp").onclick=async()=>{try{await navigator.clipboard.writeText(t);q(".e").textContent="تم النسخ ✓"}catch(e){q(".e").textContent="ما قدرنا ننسخ. انسخ كلمة المرور بنفسك."}};q("#bk").onclick=load}
async function load(){m.innerHTML="<p>لحظة...</p>";try{const j=await api("stores");j.stores?list(j.stores):askKey()}catch(x){if(x.message==="key")return askKey(say(x));m.innerHTML='<p class="e"></p><button class="p">جرّب مرة ثانية</button>';q(".e").textContent=say(x);q("button").onclick=load}}
load();
</script></body></html>`;

/* ---------- server, for this computer only ---------- */
const routes = {
  async stores() { const k = readKey(); return k ? { stores: await stores(k) } : {}; },
  async key({ key }) {
    if (typeof key !== "string" || !/^(sb_secret_|eyJ)[\w.-]+$/.test(key)) throw err("key");
    const list = await stores(key); /* only a key that works is kept */
    writeFileSync(KEYFILE, key, { mode: 0o600 });
    return { stores: list };
  },
  async forget() { rmSync(KEYFILE, { force: true }); return {}; },
  async reset({ id }) { return reset(readKey(), String(id)); },
};
const HOSTS = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
const server = http.createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer" }); res.end(body); };
  const json = (status, v) => send(status, "application/json", JSON.stringify(v));
  if (!HOSTS.includes(req.headers.host)) return json(403, { error: "host" });
  if (req.method === "GET") return req.url === "/" ? send(200, "text/html; charset=utf-8", HTML) : json(404, { error: "route" });
  const name = req.url.slice(1);
  if (req.method !== "POST" || !Object.hasOwn(routes, name) || req.headers["x-page"] !== PAGE) return json(403, { error: "page" });
  try {
    let s = "";
    for await (const c of req) if ((s += c).length > 5000) return json(413, { error: "size" });
    json(200, await routes[name](JSON.parse(s || "{}")));
  } catch (e) {
    if (!e.code || e.code.length > 7) console.error(e);
    json(400, { error: e.code || "server" });
  }
});
const open = () => {
  const url = `http://localhost:${PORT}`;
  console.log(`\n  ${url}\n\n  Close this window to stop.\n`);
  if (process.env.RESET_NO_OPEN) return;
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : [process.platform === "darwin" ? "open" : "xdg-open", [url]];
  spawn(cmd, args, { stdio: "ignore" }).on("error", () => {});
};
server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? "It is already running. Close its other window first." : e); process.exitCode = 1; });
server.listen(PORT, "127.0.0.1", open);
