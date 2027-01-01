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

// ---------- LinkedIn: Apify tìm job và bài đăng tuyển dụng, ScrapeCreators tra thông tin công ty ----------
const APIFY_ACTOR = "harvestapi~linkedin-job-search";   // không cần đăng nhập LinkedIn, khoảng $0.001/job
const APIFY_POSTS_ACTOR = "harvestapi~linkedin-post-search";   // tìm bài đăng, khoảng $0.0015-0.002/bài
const LI_MAX_JOBS = 100;       // tổng số job tối đa mỗi lần tìm (cũng để không vượt 50 request/lần chạy)
const LI_MAX_POSTS = 50;       // tổng số bài đăng tối đa mỗi lần tìm
const LI_MAX_COMPANIES = 10;   // số công ty tối đa tra ScrapeCreators mỗi lần chạy (1 công ty = 1 credit)
const LI_POSTED = ["24h", "week", "month"];
const LI_WORKPLACE = ["remote", "hybrid", "office"];
const LI_DEFAULT = { titles: ["marketing manager", "growth marketing", "social media manager", "content marketing", "community manager"],
  posts: ["hiring marketing remote", "hiring growth marketer remote", "hiring social media remote", "tuyển marketing remote"],
  locations: ["Vietnam"], posted: "week", workplace: "remote", max: 10, auto: true };

const loadLinkedIn = async env => JSON.parse((await env.STATE.get("linkedin")) || "null");
const splitList = (v, n) => [...new Set(String(v || "").split(/[,\n]/).map(x => x.trim().slice(0, 100)).filter(Boolean))].slice(0, n);
function parseLinkedInForm(form) {
  const cfg = {
    titles: splitList(form.get("titles"), 5), posts: splitList(form.get("posts"), 5), locations: splitList(form.get("locations"), 3),
    posted: LI_POSTED.includes(form.get("posted")) ? form.get("posted") : "week",
    workplace: LI_WORKPLACE.includes(form.get("workplace")) ? form.get("workplace") : "",
    max: Math.max(1, Math.min(50, Math.floor(+form.get("max")) || 10)), auto: !!form.get("auto"),
  };
  if (!cfg.titles.length && !cfg.posts.length) throw new Error("Cần ít nhất một chức danh hoặc một từ khóa bài đăng / Enter at least one job title or post keyword");
  if (cfg.titles.length && !cfg.locations.length) throw new Error("Cần ít nhất một địa điểm / Enter at least one location");
  return cfg;
}

// Chạy một actor Apify và chờ kết quả. fields: chỉ lấy các cột cần dùng cho nhẹ.
async function apify(env, actor, fields, input) {
  if (!env.APIFY_TOKEN) throw new Error("Chưa cài / missing APIFY_TOKEN");
  const q = new URLSearchParams({ timeout: "240", maxTotalChargeUsd: env.LINKEDIN_MAX_USD || "0.15", fields });
  const r = await fetch(`https://api.apify.com/v2/actors/${actor}/run-sync-get-dataset-items?${q}`, {
    method: "POST", headers: { Authorization: `Bearer ${env.APIFY_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(input),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(d)) throw new Error(`Apify ${r.status}${d?.error?.message ? ": " + d.error.message : ""}`);
  return d;
}

async function fetchLinkedInJobs(env, cfg, posted) {
  const d = await apify(env, APIFY_ACTOR, "id,title,linkedinUrl,postedDate,descriptionText,location,workplaceType,salary,applicants,company", {
    searchQueries: cfg.titles, locations: cfg.locations, postedLimit: posted, ...(cfg.workplace && { workplaceType: [cfg.workplace] }),
    maxItems: Math.min(cfg.max, Math.floor(LI_MAX_JOBS / (cfg.titles.length * cfg.locations.length))),   // tính cho từng cặp chức danh x địa điểm
  });
  const jobs = d.filter(j => j.title && (j.id || j.linkedinUrl)).map(j => {
    const c = j.company || {}, loc = j.location?.linkedinText || "", wp = (j.workplaceType || "").replace(/_/g, "-");
    return { source: "linkedin", title: j.title, company: c.name || "", desc: j.descriptionText, date: j.postedDate,
      url: j.id ? `https://www.linkedin.com/jobs/view/${j.id}` : j.linkedinUrl.split("?")[0],   // bỏ tham số theo dõi để không trùng job
      loc: [loc, wp].filter(Boolean).join(" · "),
      li: { loc, workplace: wp, salary: j.salary?.text || "", applicants: j.applicants ?? null, companyUrl: c.linkedinUrl || "",
        size: c.employeeCount ? String(c.employeeCount) : "", industry: [].concat(c.industries || []).map(x => x?.name || x).filter(x => typeof x === "string").join(", ") } };
  });
  return [...new Map(jobs.map(j => [j.url, j])).values()].slice(0, LI_MAX_JOBS);
}

// Bài đăng thường trên LinkedIn. Chưa biết vị trí/công ty, và có thể là bài của người đang tìm việc: để Gemini đọc và phân loại.
async function fetchLinkedInPosts(env, cfg, posted) {
  const d = await apify(env, APIFY_POSTS_ACTOR, "id,linkedinUrl,content,author,postedAt", {
    searchQueries: cfg.posts, postedLimit: posted, sortBy: "relevance", maxPosts: Math.min(cfg.max, Math.floor(LI_MAX_POSTS / cfg.posts.length)),
  });
  const posts = d.filter(p => p.linkedinUrl && p.content).map(p => {
    const a = p.author || {};
    return { source: "linkedin post", post: true, title: p.content.trim().split("\n")[0].slice(0, 120), company: a.name || "", desc: p.content,
      date: p.postedAt?.date, url: p.linkedinUrl.split("?")[0], loc: "",
      li: { author: a.name || "", authorUrl: (a.linkedinUrl || "").split("?")[0], authorInfo: (a.info || "").slice(0, 160),
        companyUrl: a.type === "company" ? (a.linkedinUrl || "").split("?")[0] : "" } };
  });
  return [...new Map(posts.map(p => [p.url, p])).values()].slice(0, LI_MAX_POSTS);
}

// Bổ sung thông tin công ty cho các job đạt điểm. Lỗi ở đây chỉ làm thiếu thông tin, không làm mất job.
async function enrichCompanies(env, hits, stored) {
  if (!env.SCRAPECREATORS_API_KEY) return "";
  const cache = new Map(stored.filter(j => j.li?.co).map(j => [j.li.companyUrl, j.li.co]));   // công ty đã tra rồi thì dùng lại
  const urls = [...new Set(hits.map(h => h.li?.companyUrl).filter(u => u && !cache.has(u)))].slice(0, LI_MAX_COMPANIES);
  const res = await Promise.allSettled(urls.map(async u => {
    const r = await fetch(`https://api.scrapecreators.com/v1/linkedin/company?${new URLSearchParams({ url: u })}`,
      { headers: { "x-api-key": env.SCRAPECREATORS_API_KEY } });
    if (!r.ok) throw new Error(r.status);
    const c = await r.json(), f = c.funding?.lastRound;
    cache.set(u, { website: c.website || "", industry: c.industry || "", size: c.size || (c.employeeCount ? String(c.employeeCount) : ""),
      hq: c.headquarters || "", founded: c.founded || "", funding: [f?.type, f?.amount].filter(Boolean).join(" ") });
  }));
  hits.forEach(h => { if (h.li && cache.has(h.li.companyUrl)) h.li.co = cache.get(h.li.companyUrl); });
  const bad = res.find(x => x.status === "rejected");
  return urls.length ? `scrapecreators:${bad ? `ERR(${bad.reason.message})` : urls.length}` : "";
}

// ---------- Chấm điểm bằng Gemini ----------
async function scoreBatch(env, profile, jobs) {
  const list = jobs.map((j, i) => `#${i} ${j.post ? "[BÀI ĐĂNG LINKEDIN] người đăng:" : j.title + " @"} ${j.company}\nLocation: ${j.loc || "không ghi"}\n${j.desc}`).join("\n---\n");
  const where = env.CANDIDATE_LOCATION || "Vietnam (UTC+7)";
  const txt = await gemini(env, [{ text:
    `Hồ sơ ứng viên:\n${profile}\n\nỨng viên sống ở: ${where}. Ứng viên KHÔNG thể làm job yêu cầu ở/được phép làm việc tại một vùng cụ thể ` +
    `(US, Canada, EU, UK, "must be based/located/reside in ...", cần work authorization hoặc quyền làm việc tại đó, chỉ nhận ứng viên một số nước không gồm Việt Nam). ` +
    `Yêu cầu làm việc trùng/overlap múi giờ Mỹ hoặc châu Âu thì KHÔNG phải lý do loại, ứng viên chấp nhận được. ` +
    `Với mỗi job: eligible=false chỉ khi job giới hạn nơi ở/quốc gia/quyền làm việc như trên; eligible=true nếu nhận "worldwide/anywhere", châu Á/APAC/Việt Nam, chỉ yêu cầu múi giờ, hoặc không nêu giới hạn nào.\n` +
    `Chấm độ phù hợp 0-100 về chuyên môn cho từng job dưới đây.\n` +
    (jobs.some(j => j.post) ? `Mục ghi [BÀI ĐĂNG LINKEDIN] là bài viết trên mạng xã hội: thêm "hiring":true chỉ khi người đăng đang tuyển người cho một vị trí cụ thể, ` +
      `"hiring":false nếu là người đang tìm việc, chia sẻ kinh nghiệm, quảng cáo khóa học/dịch vụ hoặc tin đã đóng. Khi hiring=true, thêm "title" là tên vị trí hợp với ứng viên nhất và "company" là công ty tuyển ("" nếu không rõ).\n` : "") +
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

// ---------- Luồng chính ----------
// mode: "cron" = mọi nguồn + LinkedIn nếu đã bật tự động; "free" = nút Chạy ngay, chỉ nguồn miễn phí; "linkedin" = chỉ LinkedIn
async function run(env, mode) {
  const profile = await env.STATE.get("profile");
  if (!profile) return "noprofile";
  const seen = JSON.parse((await env.STATE.get("seen")) || "[]");
  const known = new Set([...seen, ...(await loadJobs(env)).map(j => j.url)]);   // job đã có trong danh sách thì không chấm lại
  const { jobs, stats } = mode === "linkedin" ? { jobs: [], stats: [] } : await fetchJobs(env);
  const cfg = mode === "free" ? null : await loadLinkedIn(env);
  const li = [];
  if (cfg && (mode === "linkedin" || cfg.auto)) {
    const posted = mode === "cron" ? "24h" : cfg.posted;   // chạy hằng ngày chỉ cần tin mới trong 24h, đỡ tốn tiền
    const tasks = [cfg.titles.length && ["linkedin", fetchLinkedInJobs], cfg.posts.length && ["linkedin-posts", fetchLinkedInPosts]].filter(Boolean);
    const res = await Promise.allSettled(tasks.map(([, f]) => f(env, cfg, posted)));
    if (mode === "linkedin" && res.every(x => x.status === "rejected")) throw res[0].reason;
    res.forEach((x, i) => {
      if (x.status === "fulfilled") li.push(...x.value);
      stats.push(`${tasks[i][0]}:${x.status === "fulfilled" ? x.value.length : `ERR(${x.reason.message})`}`);
    });
  }
  // job LinkedIn đã trả tiền nên luôn được chấm hết, không tính vào MAX_PER_RUN
  const fresh = [...li.filter(j => !known.has(j.url)), ...interleave(jobs.filter(j => !known.has(j.url))).slice(0, +env.MAX_PER_RUN || 60)]
    .map(j => ({ ...j, desc: strip(typeof j.desc === "function" ? j.desc() : j.desc).slice(0, 1500) }));
  const hits = [], done = [];
  let failed = 0, excluded = 0;
  for (let i = 0; i < fresh.length; i += 10) {
    const batch = fresh.slice(i, i + 10);
    try {
      for (const s of await scoreBatch(env, profile, batch)) {
        const j = batch[s.i];
        if (j && s.eligible === false) { excluded++; continue; }   // job giới hạn US/EU... thì bỏ
        if (j?.post && s.hiring !== true) continue;   // bài đăng không phải tin tuyển dụng
        if (j && s.score >= +env.MIN_SCORE)
          hits.push({ title: (j.post && s.title) || j.title, company: (j.post && s.company) || j.company, url: j.url, source: j.source, score: s.score,
            reason: s.reason, reason_en: s.reason_en, date: new Date().toISOString().slice(0, 10), status: "Mới",
            ...(j.li && { li: j.li }) });
      }
      done.push(...batch.map(j => j.url));   // chỉ đánh dấu "đã xét" những job chấm điểm thành công
    } catch { failed += batch.length; }
  }
  const stored = await loadJobs(env);
  // trùng URL thì giữ bản đã lưu, để không mất trạng thái người dùng đã chọn
  const added = hits.filter(h => !stored.some(x => x.url === h.url));
  const note = await enrichCompanies(env, added, stored);
  if (note) stats.push(note);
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
    liEyebrow: "LinkedIn", liTitle: "Tìm việc trên LinkedIn",
    liLead: "Tìm cả mục Jobs lẫn các bài đăng tuyển người. Apify tìm, Gemini lọc và chấm điểm theo hồ sơ, rồi ScrapeCreators bổ sung thông tin công ty. Phí Apify khoảng 0,001 USD mỗi job và 0,002 USD mỗi bài đăng.",
    liTitles: "Mục Jobs: chức danh (tối đa 5, cách nhau bằng dấu phẩy, để trống nếu không tìm)", liPosts: "Bài đăng: từ khóa (tối đa 5, cách nhau bằng dấu phẩy, để trống nếu không tìm)", author: "Người đăng", liLocs: "Mục Jobs: địa điểm (tối đa 3, cách nhau bằng dấu phẩy)", liPosted: "Đăng trong", liWp: "Mục Jobs: hình thức", liMax: "Kết quả mỗi từ khóa",
    liAuto: "Tự tìm mỗi sáng 8h (chỉ tin đăng trong 24 giờ)", liSearch: "Lưu và tìm ngay", liSave: "Chỉ lưu", liSaved: "Đã lưu cài đặt LinkedIn.",
    posted: { "24h": "24 giờ", week: "1 tuần", month: "1 tháng" }, wp: { "": "Tất cả", remote: "Remote", hybrid: "Hybrid", office: "Tại văn phòng", "on-site": "Tại văn phòng" },
    liOk: "đã kết nối", liNo: "chưa có key", place: "Địa điểm", salary: "Lương", applicants: "Ứng viên", company: "Công ty", people: "nhân viên", since: "từ", web: "Website",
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
    liEyebrow: "LinkedIn", liTitle: "Search LinkedIn jobs",
    liLead: "Searches both the Jobs tab and posts from people who are hiring. Apify searches, Gemini filters and scores against your profile, then ScrapeCreators adds company details. Apify costs about $0.001 per job and $0.002 per post.",
    liTitles: "Jobs tab: titles (up to 5, comma separated, blank to skip)", liPosts: "Posts: keywords (up to 5, comma separated, blank to skip)", author: "Posted by", liLocs: "Jobs tab: locations (up to 3, comma separated)", liPosted: "Posted within", liWp: "Jobs tab: workplace", liMax: "Results per keyword",
    liAuto: "Search every morning at 8am (last 24 hours only)", liSearch: "Save and search now", liSave: "Save only", liSaved: "LinkedIn settings saved.",
    posted: { "24h": "24 hours", week: "1 week", month: "1 month" }, wp: { "": "Any", remote: "Remote", hybrid: "Hybrid", office: "On-site", "on-site": "On-site" },
    liOk: "connected", liNo: "no key yet", place: "Location", salary: "Salary", applicants: "Applicants", company: "Company", people: "employees", since: "since", web: "Website",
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
select,input[type=url],input[type=text],input[type=number],textarea{width:100%;background:#fff;color:var(--fg);border:1px solid var(--line);border-radius:0;padding:11px 12px;font:400 14px/1.5 var(--sans)}
select{width:auto;font:500 11px/1 var(--mono);letter-spacing:.1em;text-transform:uppercase;border-radius:999px;padding:10px 14px;cursor:pointer}
select:focus,input:focus,textarea:focus{outline:none;border-color:var(--fg)}
textarea{min-height:300px;resize:vertical;font:400 13px/1.6 var(--mono)}
.empty{padding:44px 16px;color:var(--faint);border:1px dashed var(--line);border-radius:16px;text-align:center}
.section{padding:56px 0 8px}
.four{display:grid;grid-template-columns:repeat(3,1fr);gap:0 20px}.four select{width:100%}.acts{display:flex;gap:10px;flex-wrap:wrap}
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
.four{grid-template-columns:1fr}.ring{width:64px;height:64px}.ring svg{width:64px;height:64px}.ring b{font-size:18px}.info{grid-template-columns:1fr}}
`;

const fmtLog = (raw, t) => {   // log lưu dạng JSON để hiển thị đúng ngôn ngữ; log cũ (text) giữ nguyên
  try { const r = JSON.parse(raw); return r && r.at ? t.logFmt(r) : raw; } catch { return raw; }
};
const ring = s => {   // vòng tròn phần trăm kiểu Jobright
  const C = 2 * Math.PI * 38, v = Math.max(0, Math.min(100, +s || 0));
  return `<div class=ring><svg width=92 height=92 viewBox="0 0 92 92"><circle cx=46 cy=46 r=38 fill=none stroke="#ffffff2e" stroke-width=5 />
<circle cx=46 cy=46 r=38 fill=none stroke="#fff" stroke-width=5 stroke-linecap=round stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - v / 100)).toFixed(1)}" /></svg><b>${v}<small>%</small></b></div>`;
};

// Các ô thông tin thêm của job LinkedIn
const liInfo = (li, t) => {
  if (!li) return "";
  const c = li.co || {}, size = c.size || li.size, cell = (k, v) => (v ? `<div><span class=eyebrow>${k}</span><span class=v>${v}</span></div>` : "");
  const co = [c.industry || li.industry, size && (/[a-z]/i.test(size) ? size : `${size} ${t.people}`), c.hq, c.founded && `${t.since} ${c.founded}`, c.funding].filter(Boolean).join(" · ");
  const author = li.author ? `<a href="${esc(safeUrl(li.authorUrl))}" target=_blank rel="noopener noreferrer">${esc(li.author)}</a>${li.authorInfo ? " · " + esc(li.authorInfo) : ""}` : "";
  return cell(t.author, author) + cell(t.place, esc([li.loc, t.wp[li.workplace] || li.workplace].filter(Boolean).join(" · "))) + cell(t.salary, esc(li.salary)) +
    cell(t.applicants, li.applicants == null ? "" : esc(String(li.applicants))) + cell(t.company, esc(co)) +
    (c.website ? cell(t.web, `<a href="${esc(safeUrl(c.website))}" target=_blank rel="noopener noreferrer">${esc(c.website.replace(/^https?:\/\/(www\.)?|\/$/g, ""))} ↗</a>`) : "");
};
const liForm = (cfg, keys, t) => {
  const opts = (vals, cur, names) => vals.map(v => `<option value="${v}"${v === cur ? " selected" : ""}>${names[v]}</option>`).join("");
  const key = (name, ok) => `<span class="pill${ok ? " g" : ""}">${name}: ${ok ? t.liOk : t.liNo}</span>`;
  return `<section class=section id=linkedin><span class=eyebrow>${t.liEyebrow}</span><h2>${t.liTitle}</h2><p class=lead>${t.liLead}</p>
<form class=card style="margin-top:22px" method=post action=/linkedin onsubmit="var b=event.submitter;if(b&&b.value==='search'){b.textContent='${t.running}';setTimeout(function(){b.disabled=true})}">
<div class=pills>${key("Apify", keys.apify)}${key("ScrapeCreators", keys.sc)}</div>
<label class=eyebrow for=li-t>${t.liTitles}</label><input type=text id=li-t name=titles value="${esc(cfg.titles.join(", "))}">
<label class=eyebrow for=li-l>${t.liLocs}</label><input type=text id=li-l name=locations value="${esc(cfg.locations.join(", "))}">
<label class=eyebrow for=li-q>${t.liPosts}</label><input type=text id=li-q name=posts value="${esc(cfg.posts.join(", "))}">
<div class=four><div><label class=eyebrow for=li-p>${t.liPosted}</label><select id=li-p name=posted>${opts(LI_POSTED, cfg.posted, t.posted)}</select></div>
<div><label class=eyebrow for=li-w>${t.liWp}</label><select id=li-w name=workplace>${opts([...LI_WORKPLACE, ""], cfg.workplace, t.wp)}</select></div>
<div><label class=eyebrow for=li-m>${t.liMax}</label><input type=number id=li-m name=max min=1 max=50 value="${cfg.max}"></div></div>
<label class=chk><input type=checkbox name=auto value=1${cfg.auto ? " checked" : ""}> ${t.liAuto}</label>
<div class=acts><button class="btn solid" name=act value=search>${t.liSearch}</button><button class=btn name=act value=save>${t.liSave}</button></div></form></section>`;
};

// filter: "" = đang theo dõi (ẩn "Bỏ qua"), "all" = tất cả, hoặc đúng tên một trạng thái
const page = ({ profile, log, msg, jobs, filter, lang, linkedin, keys }) => {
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
<div class=info><div><span class=eyebrow>${t.source}</span><span class=v>${esc(j.source)}</span></div><div><span class=eyebrow>${t.added}</span><span class=v>${esc(j.date)}</span></div>${liInfo(j.li, t)}</div>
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
${liForm(linkedin || LI_DEFAULT, keys, t)}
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
  async scheduled(_ev, env, ctx) { ctx.waitUntil(run(env, "cron")); },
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
        if (path === "/run") { const r = await run(env, "free"); msg = r === "noprofile" ? "noprofile" : "ran"; }
        if (path === "/linkedin") {
          await env.STATE.put("linkedin", JSON.stringify(parseLinkedInForm(form)));
          msg = form.get("act") !== "search" ? "liSaved" : (await run(env, "linkedin")) === "noprofile" ? "noprofile" : "ran";
        }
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
      linkedin: await loadLinkedIn(env), keys: { apify: !!env.APIFY_TOKEN, sc: !!env.SCRAPECREATORS_API_KEY },
      filter: url.searchParams.get("f") || "", msg: url.searchParams.get("m") || "", lang,
    }), { headers });
  },
};
