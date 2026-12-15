const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
const UA = { "User-Agent": "job-hunter/1.0 (personal use)" };

const esc = s => (s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const strip = h => (h || "").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ")
  .replace(/&nbsp;|&amp;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
const daysOld = d => (d ? (Date.now() - new Date(d).getTime()) / 864e5 : 0);
const getJSON = async url => {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(r.status);
  return r.json();
};
const xmlTag = (x, t) =>
  (x.match(new RegExp("<" + t + "[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</" + t + ">")) || [])[1] || "";

async function gemini(env, parts, json = false) {
  const r = await fetch(GEMINI, {
    method: "POST",
    headers: { "x-goog-api-key": env.GEMINI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: json ? { responseMimeType: "application/json" } : {} }),
  });
  const d = await r.json();
  if (!d.candidates) throw new Error(d.error?.message || "Gemini không trả kết quả");
  return d.candidates[0].content.parts[0].text;
}

// ---------- Nguồn job (API/RSS công khai, chỉ job remote) ----------
const SOURCES = {
  remotive: async () =>
    (await getJSON("https://remotive.com/api/remote-jobs?limit=100")).jobs.map(j => ({
      title: j.title, company: j.company_name, url: j.url, desc: j.description,
      date: j.publication_date, tags: (j.tags || []).join(" ") })),

  remoteok: async () =>
    (await getJSON("https://remoteok.com/api")).slice(1).map(j => ({
      title: j.position, company: j.company, url: j.url, desc: j.description,
      date: j.date, tags: (j.tags || []).join(" ") })),

  jobicy: async () =>
    (await getJSON("https://jobicy.com/api/v2/remote-jobs?count=50")).jobs.map(j => ({
      title: j.jobTitle, company: j.companyName, url: j.url, desc: j.jobDescription,
      date: j.pubDate, tags: [].concat(j.jobIndustry || [], j.jobType || []).join(" ") })),

  himalayas: async () =>
    (await getJSON("https://himalayas.app/jobs/api?limit=50")).jobs.map(j => ({
      title: j.title, company: j.companyName, url: j.applicationLink || j.guid,
      desc: j.description || j.excerpt, date: j.pubDate ? new Date(j.pubDate * 1000 || j.pubDate) : null,
      tags: (j.categories || []).join(" ") })),

  arbeitnow: async () =>
    (await getJSON("https://www.arbeitnow.com/api/job-board-api")).data.filter(j => j.remote).map(j => ({
      title: j.title, company: j.company_name, url: j.url, desc: j.description,
      date: new Date(j.created_at * 1000), tags: (j.tags || []).join(" ") })),

  // RSS: desc là hàm, chỉ đọc nội dung dài của những job đã qua bộ lọc từ khóa (đỡ tốn CPU)
  weworkremotely: async () => {
    const xml = await (await fetch("https://weworkremotely.com/remote-jobs.rss", { headers: UA })).text();
    return xml.split("<item>").slice(1).map(it => {
      const [company, ...t] = xmlTag(it, "title").split(": ");
      return { title: t.join(": ") || company, company: t.length ? company : "", url: xmlTag(it, "link"),
        desc: () => xmlTag(it, "description"), date: xmlTag(it, "pubDate"), tags: "" };
    });
  },

  remotejobs: async () => {
    const xml = await (await fetch("https://www.remotejobs.com/jobs.rss", { headers: UA })).text();
    return xml.split("<item>").slice(1).map(it => {
      const p = xmlTag(it, "title").split(" - ");   // "Tiêu đề - Công ty - Remote"
      if (p.length > 2) p.pop();
      const company = p.length > 1 ? p.pop() : "";
      return { title: p.join(" - "), company, url: xmlTag(it, "link"),
        desc: () => xmlTag(it, "description"), date: xmlTag(it, "pubDate"), tags: xmlTag(it, "category") };
    });
  },

  workingnomads: async () =>
    (await getJSON("https://www.workingnomads.com/api/exposed_jobs/")).map(j => ({
      title: j.title, company: j.company_name, url: j.url, desc: j.description,
      date: j.pub_date, tags: [j.category_name, j.tags].flat().filter(Boolean).join(" ") })),
};

// Tải job mới nhất từ mọi nguồn, rồi lọc theo từ khóa trong tiêu đề + đăng trong 30 ngày
async function fetchJobs(env) {
  const kws = env.KEYWORDS.split(",").map(k => k.trim().toLowerCase());
  const names = Object.keys(SOURCES);
  const results = await Promise.allSettled(names.map(n => SOURCES[n]()));
  const stats = [], all = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") { stats.push(`${names[i]}:${r.value.length}`); all.push(...r.value.map(j => ({ ...j, source: names[i] }))); }
    else stats.push(`${names[i]}:lỗi(${r.reason.message})`);
  });
  const jobs = all
    .filter(j => j.url && j.title && daysOld(j.date) <= 30 &&
      kws.some(k => j.title.toLowerCase().includes(k)));
  return { jobs: [...new Map(jobs.map(j => [j.url, j])).values()], stats };
}

// ---------- Chấm điểm bằng Gemini ----------
async function scoreBatch(env, profile, jobs) {
  const list = jobs.map((j, i) => `#${i} ${j.title} @ ${j.company}\n${j.desc}`).join("\n---\n");
  const txt = await gemini(env, [{ text:
    `Hồ sơ ứng viên:\n${profile}\n\nChấm độ phù hợp 0-100 cho từng job dưới đây.\n` +
    `Trả JSON: [{"i":số,"score":số,"reason":"1-2 câu tiếng Việt"}]\n\n${list}` }], true);
  return JSON.parse(txt);
}

// ---------- Danh sách job đạt điểm, lưu trong KV (khóa "jobs") ----------
const STATUSES = ["Mới", "Đã apply", "Phỏng vấn", "Từ chối", "Bỏ qua"];
const MAX_JOBS = 300;
const loadJobs = async env => JSON.parse((await env.STATE.get("jobs")) || "[]");

// Xếp xen kẽ giữa các nguồn (mới nhất trước) để một nguồn nhiều job không chiếm hết suất 20 job/ngày
function interleave(jobs) {
  const g = {};
  jobs.forEach(j => (g[j.source] ||= []).push(j));
  const lists = Object.values(g);
  lists.forEach(a => a.sort((x, y) => new Date(y.date) - new Date(x.date)));
  const out = [];
  for (let i = 0; lists.some(a => i < a.length); i++) lists.forEach(a => a[i] && out.push(a[i]));
  return out;
}

// ---------- Luồng chính (cron gọi hàm này mỗi sáng) ----------
async function run(env) {
  const profile = await env.STATE.get("profile");
  if (!profile) return "Chưa có profile, hãy import CV trước.";
  const seen = JSON.parse((await env.STATE.get("seen")) || "[]");
  const { jobs, stats } = await fetchJobs(env);
  const fresh = interleave(jobs.filter(j => !seen.includes(j.url))).slice(0, 20)
    .map(j => ({ ...j, desc: strip(typeof j.desc === "function" ? j.desc() : j.desc).slice(0, 1500) }));
  const hits = [], done = [];
  let failed = 0;
  for (let i = 0; i < fresh.length; i += 10) {
    const batch = fresh.slice(i, i + 10);
    try {
      for (const s of await scoreBatch(env, profile, batch)) {
        const j = batch[s.i];
        if (j && s.score >= +env.MIN_SCORE)
          hits.push({ title: j.title, company: j.company, url: j.url, source: j.source, score: s.score,
            reason: s.reason, date: new Date().toISOString().slice(0, 10), status: "Mới" });
      }
      done.push(...batch.map(j => j.url));   // chỉ đánh dấu "đã xét" những job chấm điểm thành công
    } catch { failed += batch.length; }
  }
  const stored = await loadJobs(env);
  await env.STATE.put("jobs", JSON.stringify([...hits, ...stored.filter(x => !hits.some(h => h.url === x.url))].slice(0, MAX_JOBS)));
  await env.STATE.put("seen", JSON.stringify([...seen, ...done].slice(-500)));
  const log = `${new Date().toISOString()} — nguồn [${stats.join(" ")}] — xét ${done.length} job mới, thêm ${hits.length} vào danh sách` +
    (failed ? `, ${failed} job chấm điểm lỗi (sẽ thử lại lần sau)` : "");
  await env.STATE.put("lastRun", log);
  return log;
}

// ---------- Import CV (PDF) / website thành profile ----------
async function importProfile(env, form) {
  const file = form.get("pdf"), url = form.get("url");
  const parts = [{ text: "Trích xuất hồ sơ ứng viên thành text gọn: chức danh mong muốn, số năm kinh nghiệm, kỹ năng, " +
    "công cụ, thành tựu có số liệu, ngành đã làm. Bỏ số điện thoại và địa chỉ." }];
  if (file && file.size) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = ""; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    parts.push({ inline_data: { mime_type: "application/pdf", data: btoa(bin) } });
  }
  if (url) {
    const html = await (await fetch(url)).text();
    parts.push({ text: "Nội dung website:\n" + strip(html).slice(0, 20000) });
  }
  if (parts.length < 2) throw new Error("Chưa chọn file PDF hoặc nhập website");
  const old = form.get("replace") ? "" : await env.STATE.get("profile");
  const fresh = await gemini(env, parts);
  await env.STATE.put("profile", old ? old + "\n\n" + fresh : fresh);
}

// ---------- Trang quản lý (giao diện theo nganpt.space: nền đen, Bebas Neue / Space Grotesk / JetBrains Mono) ----------
const safeUrl = u => (/^https?:\/\//i.test(u) ? u : "#");   // chặn link javascript: lẫn trong dữ liệu feed

const CSS = `
:root{--bg:#000;--fg:#fff;--dim:#ffffff9e;--faint:#fff6;--line:#ffffff29;--cell:#080808;
--display:"Bebas Neue","Anton",Impact,"Arial Narrow",sans-serif;
--sans:"Space Grotesk",-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;
--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--pad:clamp(16px,3vw,48px)}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--fg);font:400 15px/1.55 var(--sans);margin:0;-webkit-font-smoothing:antialiased;color-scheme:dark}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.07;z-index:0;
background:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>")}
a{color:inherit;text-decoration:none;transition:color .2s}
.wrap{max-width:1200px;margin:0 auto;padding:0 var(--pad);position:relative;z-index:1}
.nav{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.nav .wrap{display:flex;align-items:center;justify-content:space-between;height:60px;gap:12px}
.logo{font:400 26px/1 var(--display);letter-spacing:.04em}
.eyebrow{font:500 11px/1.4 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.btn{display:inline-flex;align-items:center;gap:10px;border:1px solid var(--fg);background:transparent;color:var(--fg);border-radius:999px;
padding:10px 18px;font:500 11px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;cursor:pointer;white-space:nowrap;transition:background .2s,color .2s,border-color .2s}
.btn:hover{background:var(--fg);color:var(--bg)}
.btn.solid{background:var(--fg);color:var(--bg)}.btn.solid:hover{background:transparent;color:var(--fg)}
.btn.ghost{border-color:var(--line)}.btn.ghost:hover{border-color:var(--fg)}
.btn[disabled]{opacity:.5;cursor:wait}
h1{font:400 clamp(56px,9vw,120px)/.92 var(--display);letter-spacing:-.005em;margin:18px 0 14px;text-transform:uppercase}
h2{font:400 36px/1 var(--display);letter-spacing:.02em;margin:0 0 6px;text-transform:uppercase}
.hero{padding:56px 0 28px}
.lead{color:var(--dim);max-width:620px;margin:0}
.msg{border:1px solid var(--fg);padding:12px 16px;margin:0 0 24px;font:500 13px/1.5 var(--mono)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);margin:28px 0}
.stat{padding:18px 20px;border-right:1px solid var(--line);background:var(--cell)}.stat:last-child{border-right:0}
.stat b{display:block;font:400 48px/1 var(--display)}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}
.tab{border:1px solid var(--line);border-radius:999px;padding:8px 14px;font:500 11px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.tab:hover{color:var(--fg);border-color:var(--fg)}.tab.on{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.job{display:grid;grid-template-columns:72px 1fr 150px;gap:20px;align-items:start;padding:22px 0;border-top:1px solid var(--line)}
.job:last-child{border-bottom:1px solid var(--line)}
.score{font:400 56px/.9 var(--display)}.score.mid{color:var(--dim)}
.job a.t{font:500 18px/1.3 var(--sans)}.job a.t:hover{color:var(--dim)}
.meta{font:400 11px/1.6 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--faint);margin-top:4px}
.why{color:var(--dim);margin:8px 0 0;font-size:14px}
select,input[type=text],input[type=url],textarea{width:100%;background:var(--cell);color:var(--fg);border:1px solid var(--line);border-radius:0;padding:11px 12px;font:400 14px/1.5 var(--sans)}
select{font:500 11px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;border-radius:999px;padding:10px 12px}
select:focus,input:focus,textarea:focus{outline:none;border-color:var(--fg)}
textarea{min-height:300px;resize:vertical;font:400 13px/1.6 var(--mono)}
.empty{padding:44px 0;color:var(--faint);border-top:1px solid var(--line);border-bottom:1px solid var(--line);text-align:center}
.section{padding:56px 0 8px}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:22px}
.card{border:1px solid var(--line);background:var(--cell);padding:24px}
.card h3{font:400 24px/1 var(--display);letter-spacing:.04em;margin:0 0 14px;text-transform:uppercase}
label{display:block;margin:14px 0 6px}
input[type=file]{width:100%;border:1px dashed var(--line);padding:18px;color:var(--dim);font:400 13px var(--mono);background:transparent}
input[type=file]::file-selector-button{background:transparent;color:var(--fg);border:1px solid var(--fg);border-radius:999px;padding:7px 14px;margin-right:12px;font:500 11px var(--mono);letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
.chk{display:flex;gap:10px;align-items:center;margin:14px 0 18px;color:var(--dim);font-size:14px}.chk input{width:auto}
.log{font:400 11px/1.7 var(--mono);color:var(--faint);word-break:break-word;margin:40px 0 0;padding-top:18px;border-top:1px solid var(--line)}
.foot{padding:40px 0 64px}
.pill{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:4px 10px;font:500 10px var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--dim)}
@media(max-width:760px){.stats{grid-template-columns:1fr 1fr}.stat:nth-child(2){border-right:0}.stat:nth-child(-n+2){border-bottom:1px solid var(--line)}
.cards{grid-template-columns:1fr}.job{grid-template-columns:56px 1fr;gap:14px}.job form{grid-column:2}.score{font-size:44px}}
`;

// filter: "" = đang theo dõi (ẩn "Bỏ qua"), "all" = tất cả, hoặc đúng tên một trạng thái
const page = ({ profile, log, msg, jobs, filter }) => {
  const shown = jobs.filter(j => filter === "all" || (filter ? j.status === filter : j.status !== "Bỏ qua"))
    .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score);
  const count = s => jobs.filter(j => j.status === s).length;
  const tab = (v, label) => `<a class="tab${filter === v ? " on" : ""}" href="/?f=${encodeURIComponent(v)}">${label}</a>`;
  const rows = shown.map(j => `<div class="job">
<div class="score${j.score < 85 ? " mid" : ""}">${+j.score || 0}</div>
<div><a class="t" href="${esc(safeUrl(j.url))}" target=_blank rel="noopener noreferrer">${esc(j.title)}</a>
<div class="meta">${esc(j.company)} · ${esc(j.source)} · ${esc(j.date)}</div><p class="why">${esc(j.reason)}</p></div>
<form method=post action=/status><input type=hidden name=url value="${esc(j.url)}"><input type=hidden name=f value="${esc(filter)}">
<select name=status onchange="this.form.submit()">${STATUSES.map(s => `<option${s === j.status ? " selected" : ""}>${s}</option>`).join("")}</select></form></div>`).join("");
  const hasProfile = !!(profile && profile.trim());
  return `<!doctype html><html lang=vi data-theme=dark><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Job Hunter | Ngan Pham</title><meta name=robots content=noindex>
<link rel=preconnect href=https://fonts.googleapis.com><link rel=preconnect href=https://fonts.gstatic.com crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@400;500&display=swap" rel=stylesheet>
<style>${CSS}</style><body>
<header class=nav><div class=wrap><a class=logo href=/>Job Hunter</a>
<div style="display:flex;gap:10px;align-items:center"><a class="btn ghost" href="https://nganpt.space" target=_blank rel=noopener>nganpt.space ↗</a>
<form method=post action=/run style="margin:0" onsubmit="this.querySelector('button').disabled=true;this.querySelector('button').textContent='Đang tìm…'"><button class="btn solid">Chạy ngay</button></form></div></div></header>
<main class=wrap>
<section class=hero><span class=eyebrow>Remote · Marketing · Chấm điểm bằng Gemini</span><h1>Việc remote<br>hợp với bạn</h1>
<p class=lead>Mỗi sáng 8h hệ thống tự quét các trang việc remote, so với hồ sơ của bạn và giữ lại những job đạt điểm.</p></section>
${msg ? `<p class=msg>${esc(msg)}</p>` : ""}
<div class=stats><div class=stat><span class=eyebrow>Đang theo dõi</span><b>${jobs.filter(j => j.status !== "Bỏ qua").length}</b></div>
<div class=stat><span class=eyebrow>Mới</span><b>${count("Mới")}</b></div>
<div class=stat><span class=eyebrow>Đã apply</span><b>${count("Đã apply")}</b></div>
<div class=stat><span class=eyebrow>Phỏng vấn</span><b>${count("Phỏng vấn")}</b></div></div>
<nav class=tabs>${tab("", "Đang theo dõi")}${STATUSES.map(s => tab(s, `${s} (${count(s)})`)).join("")}${tab("all", "Tất cả")}</nav>
<div>${rows || `<div class=empty>${hasProfile ? "Chưa có job nào ở mục này. Bấm “Chạy ngay” để tìm." : "Chưa có hồ sơ. Kéo xuống dưới, thêm CV hoặc website để Gemini phân tích trước."}</div>`}</div>
<section class=section id=cv><span class=eyebrow>Bước 1</span><h2>Hồ sơ của bạn</h2>
<p class=lead>Thêm CV (PDF) và/hoặc website. Gemini đọc rồi tóm tắt thành hồ sơ, và dùng chính hồ sơ này để chấm điểm từng job. Bạn có thể sửa lại bên phải.</p>
<div class=cards>
<form class=card method=post action=/import enctype=multipart/form-data onsubmit="var b=this.querySelector('button');b.disabled=true;b.textContent='Gemini đang đọc…'">
<h3>Thêm CV / website</h3><span class=pill>${hasProfile ? "Đã có hồ sơ" : "Chưa có hồ sơ"}</span>
<label class=eyebrow>CV dạng PDF</label><input type=file name=pdf accept=.pdf,application/pdf>
<label class=eyebrow>Website / portfolio</label><input type=url name=url value="https://nganpt.space" placeholder="https://">
<label class=chk><input type=checkbox name=replace value=1${hasProfile ? "" : " checked"}> Thay hồ sơ cũ (bỏ chọn để nối thêm)</label>
<button class="btn solid">Phân tích bằng Gemini</button></form>
<form class=card method=post action=/profile><h3>Hồ sơ (sửa được)</h3>
<textarea name=profile placeholder="Chưa có nội dung. Hãy thêm CV hoặc website ở bên trái.">${esc(profile)}</textarea>
<div style="margin-top:14px"><button class="btn">Lưu hồ sơ</button></div></form></div></section>
<p class=log>Lần chạy cuối: ${esc(log) || "chưa có"}</p><div class=foot></div></main></html>`;
};

export default {
  async scheduled(_ev, env, ctx) { ctx.waitUntil(run(env)); },
  async fetch(req, env) {
    if (req.headers.get("Authorization") !== "Basic " + btoa("admin:" + env.ADMIN_PASSWORD))
      return new Response("Cần đăng nhập", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="jobs"' } });
    const url = new URL(req.url), path = url.pathname;
    if (req.method === "POST") {
      const form = await req.formData();
      let msg = "";
      try {
        if (path === "/run") msg = await run(env);
        if (path === "/import") { await importProfile(env, form); msg = "Đã phân tích xong, kiểm tra lại hồ sơ bên dưới rồi bấm Lưu hồ sơ nếu cần sửa."; }
      } catch (e) { msg = "Lỗi: " + e.message; }
      if (path === "/profile") { await env.STATE.put("profile", form.get("profile")); msg = "Đã lưu"; }
      if (path === "/status") {
        const jobs = await loadJobs(env);
        const j = jobs.find(x => x.url === form.get("url")), s = form.get("status");
        if (j && STATUSES.includes(s)) { j.status = s; await env.STATE.put("jobs", JSON.stringify(jobs)); }
      }
      // chuyển hướng để F5 không gửi lại form
      return Response.redirect(`${url.origin}/?${new URLSearchParams({ f: form.get("f") || "", m: msg })}`, 303);
    }
    return new Response(page({
      profile: await env.STATE.get("profile"), log: await env.STATE.get("lastRun"), jobs: await loadJobs(env),
      filter: url.searchParams.get("f") || "", msg: url.searchParams.get("m") || "",
    }), { headers: { "content-type": "text/html;charset=utf-8" } });
  },
};
