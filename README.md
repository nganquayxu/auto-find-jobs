# Job Hunter

Cloudflare Worker tự tìm job remote mỗi sáng, chấm điểm bằng Gemini theo profile của bạn và ghi vào Notion.

```
Cron 8h VN → Worker tải job từ 6 nguồn → lọc từ khóa + 30 ngày → bỏ job đã thấy
          → Gemini chấm điểm theo profile → job ≥ MIN_SCORE được ghi vào Notion
```

Nguồn: Remotive, RemoteOK, Jobicy, Himalayas, Arbeitnow, We Work Remotely, RemoteJobs.com (RSS), Working Nomads.
Mỗi ngày xét tối đa 20 job mới, xếp xen kẽ giữa các nguồn (mới nhất trước) để một nguồn không chiếm hết suất.
Job chưa kịp xét hôm nay sẽ được xét vào những hôm sau.

## Cài đặt

1. **Notion**: tạo database với cột `Name` (Title), `Company` (Text), `URL` (URL), `Score` (Number),
   `Reason` (Text), `Status` (Select). Connect integration vào database. Lấy database ID từ link.
2. **KV**: `npx wrangler kv namespace create STATE`, dán `id` vào `wrangler.toml`.
3. **Secrets** (mỗi lệnh hỏi giá trị):
   ```
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put NOTION_TOKEN
   npx wrangler secret put NOTION_DB_ID
   npx wrangler secret put ADMIN_PASSWORD
   ```
4. **Deploy**: `npx wrangler deploy`. Domain `nganpt.space` phải dùng DNS của Cloudflare.
5. Vào `https://jobs.nganpt.space` (user `admin`), import CV/website, kiểm tra profile, bấm "Chạy ngay".

## Chỉnh

- Từ khóa và ngưỡng điểm: `[vars]` trong `wrangler.toml`.
- Thêm nguồn job: thêm một hàm vào `SOURCES` trong `src/index.js`, trả về `{title, company, url, desc, date, tags}`.
- Gói Cloudflare free giới hạn 50 request ra ngoài mỗi lần chạy, nên mỗi ngày xét tối đa 20 job mới.
