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
  const old = await env.STATE.get("profile");
  const fresh = await gemini(env, parts);
  await env.STATE.put("profile", old ? old + "\n\n" + fresh : fresh);
}

// ---------- Trang quản lý ----------
const safeUrl = u => (/^https?:\/\//i.test(u) ? u : "#");   // chặn link javascript: lẫn trong dữ liệu feed

// filter: "" = đang theo dõi (ẩn "Bỏ qua"), "all" = tất cả, hoặc đúng tên một trạng thái
const page = ({ profile, log, msg, jobs, filter }) => {
  const shown = jobs.filter(j => filter === "all" || (filter ? j.status === filter : j.status !== "Bỏ qua"))
    .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score);
  const count = s => jobs.filter(j => j.status === s).length;
  const tab = (v, label) =>
    `<a href="/?f=${encodeURIComponent(v)}" style="margin-right:14px;${filter === v ? "font-weight:700;text-decoration:none" : ""}">${label}</a>`;
  const rows = shown.map(j => `<tr style="border-top:1px solid #8884"><td style="padding:10px 8px;font-weight:700">${j.score}</td>
<td style="padding:10px 8px"><a href="${esc(safeUrl(j.url))}" target=_blank rel="noopener noreferrer">${esc(j.title)}</a><br>
<small>${esc(j.company)} · ${esc(j.source)} · ${esc(j.date)}</small><br><small style="opacity:.75">${esc(j.reason)}</small></td>
<td style="padding:10px 8px"><form method=post action=/status><input type=hidden name=url value="${esc(j.url)}">
<input type=hidden name=f value="${esc(filter)}"><select name=status onchange="this.form.submit()">
${STATUSES.map(s => `<option${s === j.status ? " selected" : ""}>${s}</option>`).join("")}</select></form></td></tr>`).join("");
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Job Hunter</title><body style="font:15px system-ui;max-width:900px;margin:2rem auto;padding:0 1rem">
<h2>Job Hunter</h2>${msg ? `<p><b>${esc(msg)}</b></p>` : ""}
<p><small>Lần chạy cuối: ${esc(log) || "chưa có"}</small></p>
<p>${tab("", "Đang theo dõi")}${STATUSES.map(s => tab(s, `${s} (${count(s)})`)).join("")}${tab("all", "Tất cả")}</p>
<table style="width:100%;border-collapse:collapse">${rows || `<tr><td style="padding:16px 8px;opacity:.7">Chưa có job nào ở mục này.</td></tr>`}</table>
<hr><form method=post action=/run><button>Chạy ngay</button></form>
<details style="margin-top:1rem"><summary>Profile &amp; import CV</summary>
<h3>Import (sẽ nối vào profile)</h3>
<form method=post action=/import enctype=multipart/form-data>
PDF CV: <input type=file name=pdf accept=.pdf><br><br>Website: <input name=url value="https://nganpt.space" size=40><br><br>
<button>Import</button></form>
<h3>Profile (sửa được)</h3>
<form method=post action=/profile><textarea name=profile rows=18 style="width:100%">${esc(profile)}</textarea><br><button>Lưu profile</button></form>
</details>`;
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
      if (path === "/run") msg = await run(env);
      if (path === "/import") { await importProfile(env, form); msg = "Đã import"; }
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
