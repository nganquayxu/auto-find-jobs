const geminiUrl = env => `https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL || "gemini-3.5-flash"}:generateContent`;
const UA = { "User-Agent": "job-hunter/1.0 (personal use)" };

const esc = s => (s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const strip = h => (h || "").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ")
  .replace(/&nbsp;|&amp;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
const dec = s => (s || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n));
const daysOld = d => (d ? (Date.now() - new Date(d).getTime()) / 864e5 : 0);
const getJSON = async url => {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(r.status);
  return r.json();
};
const xmlTag = (x, t) =>
  (x.match(new RegExp("<" + t + "[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</" + t + ">")) || [])[1] || "";

async function gemini(env, parts, json = false) {
  const r = await fetch(geminiUrl(env), {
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
      date: j.publication_date, loc: j.candidate_required_location, tags: (j.tags || []).join(" ") })),

  remoteok: async () =>
    (await getJSON("https://remoteok.com/api")).slice(1).map(j => ({
      title: j.position, company: j.company, url: j.url, desc: j.description,
      date: j.date, loc: j.location, tags: (j.tags || []).join(" ") })),

  jobicy: async () =>
    (await getJSON("https://jobicy.com/api/v2/remote-jobs?count=50")).jobs.map(j => ({
      title: j.jobTitle, company: j.companyName, url: j.url, desc: j.jobDescription,
      date: j.pubDate, loc: [].concat(j.jobGeo || []).join(", "), tags: [].concat(j.jobIndustry || [], j.jobType || []).join(" ") })),

  himalayas: async () =>
    (await getJSON("https://himalayas.app/jobs/api?limit=50")).jobs.map(j => ({
      title: j.title, company: j.companyName, url: j.applicationLink || j.guid,
      desc: j.description || j.excerpt, date: j.pubDate ? new Date(j.pubDate * 1000 || j.pubDate) : null,
      loc: [].concat(j.locationRestrictions || []).join(", "), tags: (j.categories || []).join(" ") })),

  arbeitnow: async () =>
    (await getJSON("https://www.arbeitnow.com/api/job-board-api")).data.filter(j => j.remote).map(j => ({
      title: j.title, company: j.company_name, url: j.url, desc: j.description,
      date: new Date(j.created_at * 1000), loc: j.location, tags: (j.tags || []).join(" ") })),

  // RSS: desc là hàm, chỉ đọc nội dung dài của những job đã qua bộ lọc từ khóa (đỡ tốn CPU)
  weworkremotely: async () => {
    const xml = await (await fetch("https://weworkremotely.com/remote-jobs.rss", { headers: UA })).text();
    return xml.split("<item>").slice(1).map(it => {
      const [company, ...t] = xmlTag(it, "title").split(": ");
      return { title: t.join(": ") || company, company: t.length ? company : "", url: xmlTag(it, "link"),
        desc: () => xmlTag(it, "description"), loc: xmlTag(it, "region"), date: xmlTag(it, "pubDate"), tags: "" };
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
      date: j.pub_date, loc: j.location, tags: [j.category_name, j.tags].flat().filter(Boolean).join(" ") })),
};

// Tải job mới nhất từ mọi nguồn, rồi lọc theo từ khóa trong tiêu đề + đăng trong 30 ngày
async function fetchJobs(env) {
  const kws = env.KEYWORDS.split(",").map(k => k.trim().toLowerCase());
  const names = Object.keys(SOURCES);
  const results = await Promise.allSettled(names.map(n => SOURCES[n]()));
  const stats = [], all = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") { stats.push(`${names[i]}:${r.value.length}`); all.push(...r.value.map(j => ({ ...j, source: names[i] }))); }
    else stats.push(`${names[i]}:ERR(${r.reason.message})`);
  });
  const jobs = all
    .filter(j => j.url && j.title && daysOld(j.date) <= 30 &&
      kws.some(k => j.title.toLowerCase().includes(k)));
  return { jobs: [...new Map(jobs.map(j => [j.url, j])).values()], stats };
}

// ---------- Chấm điểm bằng Gemini ----------
async function scoreBatch(env, profile, jobs) {
  const list = jobs.map((j, i) => `#${i} ${j.title} @ ${j.company}\nLocation: ${j.loc || "không ghi"}\n${j.desc}`).join("\n---\n");
  const where = env.CANDIDATE_LOCATION || "Vietnam (UTC+7)";
  const txt = await gemini(env, [{ text:
    `Hồ sơ ứng viên:\n${profile}\n\nỨng viên sống ở: ${where}. Ứng viên KHÔNG thể làm job yêu cầu ở/được phép làm việc tại một vùng cụ thể ` +
    `(US, Canada, EU, UK, "must be based/located/reside in ...", cần work authorization hoặc quyền làm việc tại đó, chỉ nhận ứng viên một số nước không gồm Việt Nam). ` +
    `Yêu cầu làm việc trùng/overlap múi giờ Mỹ hoặc châu Âu thì KHÔNG phải lý do loại, ứng viên chấp nhận được. ` +
    `Với mỗi job: eligible=false chỉ khi job giới hạn nơi ở/quốc gia/quyền làm việc như trên; eligible=true nếu nhận "worldwide/anywhere", châu Á/APAC/Việt Nam, chỉ yêu cầu múi giờ, hoặc không nêu giới hạn nào.\n` +
    `Chấm độ phù hợp 0-100 về chuyên môn cho từng job dưới đây.\n` +
    `Trả JSON: [{"i":số,"score":số,"eligible":true|false,"reason":"1-2 câu tiếng Việt","reason_en":"same reason in 1-2 English sentences"}]\n\n${list}` }], true);
  return JSON.parse(txt);
}

// ---------- Danh sách job đạt điểm, lưu trong KV (khóa "jobs") ----------
const STATUSES = ["Mới", "Đã apply", "Phỏng vấn", "Từ chối", "Bỏ qua"];
const MAX_JOBS = 300;
const MAX_SEEN = 3000;   // đủ cho hơn 30 ngày x 60 job, để job còn trong hạn lọc không bị chấm lại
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
  if (!profile) return "noprofile";
  const seen = JSON.parse((await env.STATE.get("seen")) || "[]");
  const known = new Set([...seen, ...(await loadJobs(env)).map(j => j.url)]);   // job đã có trong danh sách thì không chấm lại
  const { jobs, stats } = await fetchJobs(env);
  const fresh = interleave(jobs.filter(j => !known.has(j.url))).slice(0, +env.MAX_PER_RUN || 60)
    .map(j => ({ ...j, desc: strip(typeof j.desc === "function" ? j.desc() : j.desc).slice(0, 1500) }));
  const hits = [], done = [];
  let failed = 0, excluded = 0;
  for (let i = 0; i < fresh.length; i += 10) {
    const batch = fresh.slice(i, i + 10);
    try {
      for (const s of await scoreBatch(env, profile, batch)) {
        const j = batch[s.i];
        if (j && s.eligible === false) { excluded++; continue; }   // job giới hạn US/EU... thì bỏ
        if (j && s.score >= +env.MIN_SCORE)
          hits.push({ title: j.title, company: j.company, url: j.url, source: j.source, score: s.score,
            reason: s.reason, reason_en: s.reason_en, date: new Date().toISOString().slice(0, 10), status: "Mới" });
      }
      done.push(...batch.map(j => j.url));   // chỉ đánh dấu "đã xét" những job chấm điểm thành công
    } catch { failed += batch.length; }
  }
  const stored = await loadJobs(env);
  // trùng URL thì giữ bản đã lưu, để không mất trạng thái người dùng đã chọn
  const added = hits.filter(h => !stored.some(x => x.url === h.url));
  await env.STATE.put("jobs", JSON.stringify([...added, ...stored].slice(0, MAX_JOBS)));
  await env.STATE.put("seen", JSON.stringify([...seen, ...done].slice(-MAX_SEEN)));
  const rec = { at: new Date().toISOString(), stats, done: done.length, added: added.length, excluded, failed };
  await env.STATE.put("lastRun", JSON.stringify(rec));
  return rec;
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

// ---------- Trang quản lý (light theme theo nganpt.space; font hỗ trợ tiếng Việt; VI/EN) ----------
const safeUrl = u => (/^https?:\/\//i.test(u) ? u : "#");   // chặn link javascript: lẫn trong dữ liệu feed

const T = {
  vi: {
    eyebrow: "Remote · Marketing · Chấm điểm bằng Gemini", h1: "Việc remote hợp với bạn",
    lead: "Mỗi sáng 8h hệ thống tự quét các trang việc remote, so với hồ sơ của bạn và giữ lại những job đạt điểm.",
    run: "Chạy ngay", running: "Đang tìm…", tracking: "Đang theo dõi", all: "Tất cả",
    empty: "Chưa có job nào ở mục này. Bấm “Chạy ngay” để tìm.", emptyNoProfile: "Chưa có hồ sơ. Kéo xuống dưới, thêm CV hoặc website để Gemini phân tích trước.",
    step: "Bước 1", cvTitle: "Hồ sơ của bạn",
    cvLead: "Thêm CV (PDF) và/hoặc website. Gemini đọc rồi tóm tắt thành hồ sơ, và dùng chính hồ sơ này để chấm điểm từng job. Bạn có thể sửa lại bên cạnh.",
    addCv: "Thêm CV / website", has: "Đã có hồ sơ", none: "Chưa có hồ sơ", pdf: "CV dạng PDF", site: "Website / portfolio",
    replace: "Thay hồ sơ cũ (bỏ chọn để nối thêm)", analyze: "Phân tích bằng Gemini", analyzing: "Gemini đang đọc…",
    profile: "Hồ sơ (sửa được)", ph: "Chưa có nội dung. Hãy thêm CV hoặc website.", save: "Lưu hồ sơ",
    lastRun: "Lần chạy cuối", never: "chưa có", source: "Nguồn", added: "Ngày thêm", open: "Xem job",
    today: "Hôm nay", ago: n => `${n} ngày trước`, great: "Rất phù hợp", good: "Khá phù hợp", fair: "Tạm được",
    st: { "Mới": "Mới", "Đã apply": "Đã apply", "Phỏng vấn": "Phỏng vấn", "Từ chối": "Từ chối", "Bỏ qua": "Bỏ qua" },
    statNew: "Mới", statApplied: "Đã apply", statInterview: "Phỏng vấn",
    imported: "Đã phân tích xong. Kiểm tra lại hồ sơ bên dưới, sửa nếu cần rồi bấm Lưu hồ sơ.", saved: "Đã lưu hồ sơ.",
    noprofile: "Chưa có hồ sơ, hãy thêm CV trước.", errPrefix: "Lỗi: ", ran: "Đã chạy xong, xem kết quả ở cuối trang.",
    logFmt: r => `${r.at.slice(0, 16).replace("T", " ")} UTC — nguồn [${r.stats.join(" ")}] — xét ${r.done} job mới, loại ${r.excluded || 0} job giới hạn khu vực, thêm ${r.added} vào danh sách` + (r.failed ? `, ${r.failed} job chấm điểm lỗi (sẽ thử lại lần sau)` : ""),
  },
  en: {
    eyebrow: "Remote · Marketing · Scored by Gemini", h1: "Remote jobs that fit you",
    lead: "Every morning at 8am it scans remote job boards, compares each job with your profile and keeps the ones that score well.",
    run: "Run now", running: "Searching…", tracking: "Tracking", all: "All",
    empty: "No jobs here yet. Press “Run now” to search.", emptyNoProfile: "No profile yet. Scroll down and add your CV or website so Gemini can analyze it first.",
    step: "Step 1", cvTitle: "Your profile",
    cvLead: "Add your CV (PDF) and/or website. Gemini reads it, summarizes it into a profile and uses that profile to score every job. You can edit it next to it.",
    addCv: "Add CV / website", has: "Profile ready", none: "No profile yet", pdf: "CV as PDF", site: "Website / portfolio",
    replace: "Replace the old profile (untick to append)", analyze: "Analyze with Gemini", analyzing: "Gemini is reading…",
    profile: "Profile (editable)", ph: "Nothing here yet. Add your CV or website.", save: "Save profile",
    lastRun: "Last run", never: "never", source: "Source", added: "Added", open: "View job",
    today: "Today", ago: n => `${n} day${n === 1 ? "" : "s"} ago`, great: "Great match", good: "Good match", fair: "Fair match",
    st: { "Mới": "New", "Đã apply": "Applied", "Phỏng vấn": "Interview", "Từ chối": "Rejected", "Bỏ qua": "Skipped" },
    statNew: "New", statApplied: "Applied", statInterview: "Interview",
    imported: "Analysis done. Review the profile below, edit if needed, then press Save profile.", saved: "Profile saved.",
    noprofile: "No profile yet, add your CV first.", errPrefix: "Error: ", ran: "Run finished, see the result at the bottom of the page.",
    logFmt: r => `${r.at.slice(0, 16).replace("T", " ")} UTC — sources [${r.stats.join(" ")}] — checked ${r.done} new jobs, excluded ${r.excluded || 0} region-restricted, added ${r.added} to the list` + (r.failed ? `, ${r.failed} jobs failed to score (will retry next time)` : ""),
  },
};
const mapMsg = (t, m) =>
  !m ? "" : T.vi[m] && typeof t[m] === "string" ? t[m] : m.startsWith("err:") ? t.errPrefix + m.slice(4) : m;

const CSS = `
:root{--bg:#fff;--fg:#000;--dim:#0000009e;--faint:#0000006b;--line:#00000024;--cell:#f4f4f4;
--display:"Bebas Neue","Anton",Impact,"Arial Narrow",sans-serif;
--sans:"Space Grotesk",-apple-system,BlinkMacSystemFont,"Segoe UI",Helvetica,Arial,sans-serif;
--mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--pad:clamp(16px,3vw,48px)}
*{box-sizing:border-box}
body{background:var(--bg);color:var(--fg);font:400 15px/1.55 var(--sans);margin:0;-webkit-font-smoothing:antialiased;color-scheme:light}
body:before{content:"";position:fixed;inset:0;pointer-events:none;opacity:.05;z-index:0;
background:url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>")}
a{color:inherit;text-decoration:none;transition:color .2s}
.wrap{max-width:1100px;margin:0 auto;padding:0 var(--pad);position:relative;z-index:1}
.nav{position:sticky;top:0;z-index:50;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
.nav .wrap{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;min-height:60px;padding-top:8px;padding-bottom:8px;gap:8px 12px}
.logo{font:700 20px/1 var(--sans);letter-spacing:-.02em}
.eyebrow{font:500 11px/1.4 var(--mono);letter-spacing:.14em;text-transform:uppercase;color:var(--faint)}
.btn{display:inline-flex;align-items:center;gap:10px;border:1px solid var(--fg);background:transparent;color:var(--fg);border-radius:999px;
padding:10px 18px;font:500 11px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;cursor:pointer;white-space:nowrap;transition:background .2s,color .2s,border-color .2s}
.btn:hover{background:var(--fg);color:var(--bg)}
.btn.solid{background:var(--fg);color:var(--bg)}.btn.solid:hover{background:transparent;color:var(--fg)}
.btn.ghost{border-color:var(--line)}.btn.ghost:hover{border-color:var(--fg);background:transparent;color:var(--fg)}
.btn[disabled]{opacity:.5;cursor:wait}
.lang{display:flex;border:1px solid var(--line);border-radius:999px;overflow:hidden}
.lang a{padding:9px 12px;font:500 11px/1 var(--mono);letter-spacing:.1em;color:var(--faint)}.lang a.on{background:var(--fg);color:var(--bg)}
h1{font:700 clamp(40px,6.4vw,84px)/1 var(--sans);letter-spacing:-.04em;margin:16px 0 14px}
h2{font:700 32px/1.1 var(--sans);letter-spacing:-.03em;margin:8px 0 8px}
.hero{padding:52px 0 20px}
.lead{color:var(--dim);max-width:640px;margin:0}
.msg{border:1px solid var(--fg);padding:12px 16px;margin:0 0 24px;font:500 13px/1.5 var(--mono);background:var(--cell)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);border:1px solid var(--line);margin:28px 0;border-radius:14px;overflow:hidden}
.stat{padding:18px 20px;border-right:1px solid var(--line);background:var(--cell)}.stat:last-child{border-right:0}
.stat b{display:block;font:400 48px/1 var(--display);margin-top:6px}
.tabs{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px}
.tab{border:1px solid var(--line);border-radius:999px;padding:8px 14px;font:500 11px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;color:var(--faint)}
.tab:hover{color:var(--fg);border-color:var(--fg)}.tab.on{background:var(--fg);color:var(--bg);border-color:var(--fg)}
.job{display:grid;grid-template-columns:1fr 176px;gap:16px;margin:0 0 16px}
.jl{background:var(--cell);border:1px solid var(--line);border-radius:16px;padding:20px 22px}
.pills{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.pill{display:inline-block;border-radius:6px;padding:3px 9px;font:500 12px/1.4 var(--sans);background:#e6e6e6}
.pill.g{background:#d9f3e4;color:#14633a}
.job a.t{font:700 22px/1.25 var(--sans);letter-spacing:-.02em}.job a.t:hover{color:var(--dim)}
.co{color:var(--dim);margin:2px 0 0;font-size:15px}.co b{color:var(--fg);font-weight:500}
.info{display:grid;grid-template-columns:1fr 1fr;gap:10px 20px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);padding:14px 0;margin:16px 0}
.info span{display:block}.info .v{font:500 14px/1.4 var(--sans);margin-top:2px}
.bot{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}
.bot form{margin:0}
.rt{border-radius:16px;background:#000;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:20px 12px;text-align:center}
.ring{position:relative;width:92px;height:92px}.ring svg{transform:rotate(-90deg)}
.ring b{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:700 26px/1 var(--sans)}.ring b small{font-size:13px;margin:6px 0 0 1px}
.rt .lab{font:700 13px/1.3 var(--sans);letter-spacing:.06em;text-transform:uppercase}
select,input[type=url],textarea{width:100%;background:#fff;color:var(--fg);border:1px solid var(--line);border-radius:0;padding:11px 12px;font:400 14px/1.5 var(--sans)}
select{width:auto;font:500 11px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;border-radius:999px;padding:10px 14px;cursor:pointer}
select:focus,input:focus,textarea:focus{outline:none;border-color:var(--fg)}
textarea{min-height:300px;resize:vertical;font:400 13px/1.6 var(--mono)}
.empty{padding:44px 16px;color:var(--faint);border:1px dashed var(--line);border-radius:16px;text-align:center}
.section{padding:56px 0 8px}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:22px}
.card{border:1px solid var(--line);background:var(--cell);padding:24px;border-radius:16px}
.card h3{font:700 20px/1.2 var(--sans);letter-spacing:-.02em;margin:0 0 12px}
label.eyebrow{display:block;margin:16px 0 6px}
input[type=file]{width:100%;border:1px dashed var(--line);padding:18px;color:var(--dim);font:400 13px var(--mono);background:#fff}
input[type=file]::file-selector-button{background:transparent;color:var(--fg);border:1px solid var(--fg);border-radius:999px;padding:7px 14px;margin-right:12px;font:500 11px var(--mono);letter-spacing:.1em;text-transform:uppercase;cursor:pointer}
.chk{display:flex;gap:10px;align-items:center;margin:14px 0 18px;color:var(--dim);font-size:14px}.chk input{width:auto}
.log{font:400 11px/1.7 var(--mono);color:var(--faint);word-break:break-word;margin:40px 0 0;padding:18px 0 64px;border-top:1px solid var(--line)}
@media(max-width:760px){.stats{grid-template-columns:1fr 1fr}.stat:nth-child(2){border-right:0}.stat:nth-child(-n+2){border-bottom:1px solid var(--line)}
.cards{grid-template-columns:1fr}.job{grid-template-columns:1fr}.rt{flex-direction:row;justify-content:flex-start;padding:14px 18px;gap:16px}
.ring{width:64px;height:64px}.ring svg{width:64px;height:64px}.ring b{font-size:18px}.info{grid-template-columns:1fr}}
`;

const fmtLog = (raw, t) => {   // log lưu dạng JSON để hiển thị đúng ngôn ngữ; log cũ (text) giữ nguyên
  try { const r = JSON.parse(raw); return r && r.at ? t.logFmt(r) : raw; } catch { return raw; }
};
const ring = s => {   // vòng tròn phần trăm kiểu Jobright
  const C = 2 * Math.PI * 38, v = Math.max(0, Math.min(100, +s || 0));
  return `<div class=ring><svg width=92 height=92 viewBox="0 0 92 92"><circle cx=46 cy=46 r=38 fill=none stroke="#ffffff2e" stroke-width=5 />
<circle cx=46 cy=46 r=38 fill=none stroke="#fff" stroke-width=5 stroke-linecap=round stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - v / 100)).toFixed(1)}" /></svg><b>${v}<small>%</small></b></div>`;
};

// filter: "" = đang theo dõi (ẩn "Bỏ qua"), "all" = tất cả, hoặc đúng tên một trạng thái
const page = ({ profile, log, msg, jobs, filter, lang }) => {
  const t = T[lang] || T.vi;
  const shown = jobs.filter(j => filter === "all" || (filter ? j.status === filter : j.status !== "Bỏ qua"))
    .sort((a, b) => b.date.localeCompare(a.date) || b.score - a.score);
  const count = s => jobs.filter(j => j.status === s).length;
  const tab = (v, label) => `<a class="tab${filter === v ? " on" : ""}" href="/?f=${encodeURIComponent(v)}">${label}</a>`;
  const age = d => { const n = Math.floor(daysOld(d)); return n <= 0 ? t.today : t.ago(n); };
  const rows = shown.map(j => `<div class=job><div class=jl>
<div class=pills><span class="pill g">${esc(age(j.date))}</span><span class=pill>${esc(j.source)}</span></div>
<a class=t href="${esc(safeUrl(j.url))}" target=_blank rel="noopener noreferrer">${esc(dec(j.title))}</a>
<p class=co><b>${esc(dec(j.company))}</b>${(lang === "en" ? j.reason_en || j.reason : j.reason) ? " / " + esc(lang === "en" ? j.reason_en || j.reason : j.reason) : ""}</p>
<div class=info><div><span class=eyebrow>${t.source}</span><span class=v>${esc(j.source)}</span></div><div><span class=eyebrow>${t.added}</span><span class=v>${esc(j.date)}</span></div></div>
<div class=bot><form method=post action=/status><input type=hidden name=url value="${esc(j.url)}"><input type=hidden name=f value="${esc(filter)}">
<select name=status onchange="this.form.submit()">${STATUSES.map(s => `<option value="${s}"${s === j.status ? " selected" : ""}>${t.st[s]}</option>`).join("")}</select></form>
<a class="btn solid" href="${esc(safeUrl(j.url))}" target=_blank rel="noopener noreferrer">${t.open} ↗</a></div></div>
<div class=rt>${ring(j.score)}<div class=lab>${j.score >= 85 ? t.great : j.score >= 75 ? t.good : t.fair}</div></div></div>`).join("");
  const hasProfile = !!(profile && profile.trim());
  const lg = (l, label) => `<a class="${lang === l ? "on" : ""}" href="/?f=${encodeURIComponent(filter)}&lang=${l}">${label}</a>`;
  return `<!doctype html><html lang=${lang} data-theme=light><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Job Hunter | Ngan Pham</title><meta name=robots content=noindex>
<link rel=preconnect href=https://fonts.googleapis.com><link rel=preconnect href=https://fonts.gstatic.com crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Bebas+Neue&family=JetBrains+Mono:wght@400;500&family=Space+Grotesk:wght@400;500;700&display=swap" rel=stylesheet>
<style>${CSS}</style><body>
<header class=nav><div class=wrap><a class=logo href=/>Job Hunter</a>
<div style="display:flex;gap:10px;align-items:center"><div class=lang>${lg("vi", "VI")}${lg("en", "EN")}</div>
<form method=post action=/run style="margin:0" onsubmit="var b=this.querySelector('button');b.disabled=true;b.textContent='${t.running}'"><button class="btn solid">${t.run}</button></form></div></div></header>
<main class=wrap>
<section class=hero><span class=eyebrow>${t.eyebrow}</span><h1>${t.h1}</h1><p class=lead>${t.lead}</p></section>
${msg ? `<p class=msg>${esc(mapMsg(t, msg))}</p>` : ""}
<div class=stats><div class=stat><span class=eyebrow>${t.tracking}</span><b>${jobs.filter(j => j.status !== "Bỏ qua").length}</b></div>
<div class=stat><span class=eyebrow>${t.statNew}</span><b>${count("Mới")}</b></div>
<div class=stat><span class=eyebrow>${t.statApplied}</span><b>${count("Đã apply")}</b></div>
<div class=stat><span class=eyebrow>${t.statInterview}</span><b>${count("Phỏng vấn")}</b></div></div>
<nav class=tabs>${tab("", t.tracking)}${STATUSES.map(s => tab(s, `${t.st[s]} (${count(s)})`)).join("")}${tab("all", t.all)}</nav>
<div>${rows || `<div class=empty>${hasProfile ? t.empty : t.emptyNoProfile}</div>`}</div>
<section class=section id=cv><span class=eyebrow>${t.step}</span><h2>${t.cvTitle}</h2><p class=lead>${t.cvLead}</p>
<div class=cards>
<form class=card method=post action=/import enctype=multipart/form-data onsubmit="var b=this.querySelector('button');b.disabled=true;b.textContent='${t.analyzing}'">
<h3>${t.addCv}</h3><span class=pill style="background:${hasProfile ? "#d9f3e4" : "#e6e6e6"}">${hasProfile ? t.has : t.none}</span>
<label class=eyebrow>${t.pdf}</label><input type=file name=pdf accept=.pdf,application/pdf>
<label class=eyebrow>${t.site}</label><input type=url name=url value="https://nganpt.space" placeholder="https://">
<label class=chk><input type=checkbox name=replace value=1${hasProfile ? "" : " checked"}> ${t.replace}</label>
<button class="btn solid">${t.analyze}</button></form>
<form class=card method=post action=/profile><h3>${t.profile}</h3>
<textarea name=profile placeholder="${esc(t.ph)}">${esc(profile)}</textarea>
<div style="margin-top:14px"><button class=btn>${t.save}</button></div></form></div></section>
<p class=log>${t.lastRun}: ${esc(fmtLog(log, t)) || t.never}</p></main></html>`;
};

export default {
  async scheduled(_ev, env, ctx) { ctx.waitUntil(run(env)); },
  async fetch(req, env) {
    if (!env.ADMIN_PASSWORD) return new Response("ADMIN_PASSWORD chưa được cài / not set", { status: 503 });   // tránh mật khẩu mặc định "undefined"
    if (req.headers.get("Authorization") !== "Basic " + btoa("admin:" + env.ADMIN_PASSWORD))
      return new Response("Cần đăng nhập / Login required", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="jobs"' } });
    const url = new URL(req.url), path = url.pathname;
    const qLang = url.searchParams.get("lang");
    const cLang = (req.headers.get("Cookie") || "").match(/(?:^|;\s*)lang=(vi|en)/)?.[1];
    const lang = qLang === "vi" || qLang === "en" ? qLang : cLang || "vi";
    if (req.method === "POST") {
      const form = await req.formData();
      let msg = "";
      try {
        if (path === "/run") { const r = await run(env); msg = r === "noprofile" ? "noprofile" : "ran"; }
        if (path === "/import") { await importProfile(env, form); msg = "imported"; }
      } catch (e) { msg = "err:" + e.message; }
      if (path === "/profile") { await env.STATE.put("profile", form.get("profile")); msg = "saved"; }
      if (path === "/status") {
        const jobs = await loadJobs(env);
        const j = jobs.find(x => x.url === form.get("url")), s = form.get("status");
        if (j && STATUSES.includes(s)) { j.status = s; await env.STATE.put("jobs", JSON.stringify(jobs)); }
      }
      // chuyển hướng để F5 không gửi lại form
      return Response.redirect(`${url.origin}/?${new URLSearchParams({ f: form.get("f") || "", m: msg })}`, 303);
    }
    const headers = { "content-type": "text/html;charset=utf-8" };
    if (qLang === lang) headers["Set-Cookie"] = `lang=${lang}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax`;
    return new Response(page({
      profile: await env.STATE.get("profile"), log: await env.STATE.get("lastRun"), jobs: await loadJobs(env),
      filter: url.searchParams.get("f") || "", msg: url.searchParams.get("m") || "", lang,
    }), { headers });
  },
};
