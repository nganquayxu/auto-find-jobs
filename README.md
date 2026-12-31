# Job Hunter

Cloudflare Worker tự tìm job remote mỗi sáng, chấm điểm bằng Gemini theo profile của bạn và hiện kết quả
ngay trên trang quản lý `jobs.nganpt.space`.

![Giao diện quản lý Job Hunter](docs/dashboard.png)

*Ảnh minh hoạ giao diện quản lý, dùng dữ liệu giả.*

```
Cron 8h VN → Worker tải job từ 8 nguồn → lọc từ khóa + 30 ngày → bỏ job đã thấy
          → Gemini chấm điểm theo profile → job ≥ MIN_SCORE được lưu vào KV
          → xem và đổi trạng thái (Mới / Đã apply / Phỏng vấn / Từ chối / Bỏ qua) trên trang quản lý
```

Nguồn: Remotive, RemoteOK, Jobicy, Himalayas, Arbeitnow, We Work Remotely, RemoteJobs.com (RSS), Working Nomads.
Mỗi ngày xét tối đa 20 job mới, xếp xen kẽ giữa các nguồn (mới nhất trước) để một nguồn không chiếm hết suất.
Job chưa kịp xét hôm nay, hoặc chấm điểm bị lỗi, sẽ được xét vào những hôm sau.

Danh sách giữ tối đa 300 job gần nhất trong Cloudflare KV (khóa `jobs`), không cần database riêng.

## LinkedIn

Mục "Tìm việc trên LinkedIn" trên trang quản lý tìm cả mục Jobs (theo chức danh, địa điểm, hình thức) và các bài đăng tuyển người (theo từ khóa).

- **Apify** (actor `harvestapi/linkedin-job-search`) tìm job, khoảng 0,001 USD/job. Mỗi lần tìm tối đa 100 job và không quá `LINKEDIN_MAX_USD`.
- **Apify** (actor `harvestapi/linkedin-post-search`) tìm bài đăng, khoảng 0,002 USD/bài, tối đa 50 bài và cũng không quá `LINKEDIN_MAX_USD`.
  Gemini bỏ bài không phải tin tuyển dụng và rút ra tên vị trí, công ty.
- Gemini chấm điểm toàn bộ kết quả tìm được, không tính vào `MAX_PER_RUN`.
- **ScrapeCreators** bổ sung quy mô, ngành, website, gọi vốn cho công ty của job đạt điểm (1 credit/công ty, tối đa 10 công ty mỗi lần). Không có key thì bỏ qua bước này.
- Bật "Tự tìm mỗi sáng" thì cron 8h cũng tìm LinkedIn, chỉ lấy job trong 24 giờ. Nút "Chạy ngay" chỉ quét các nguồn miễn phí.

## Cài đặt

1. **KV**: `npx wrangler kv namespace create STATE`, dán `id` vào `wrangler.toml`.
2. **Secrets** (mỗi lệnh hỏi giá trị):
   ```
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put ADMIN_PASSWORD
   npx wrangler secret put APIFY_TOKEN              # cho LinkedIn
   npx wrangler secret put SCRAPECREATORS_API_KEY   # thông tin công ty, không bắt buộc
   ```
3. **Deploy**: `npx wrangler deploy`. Domain `nganpt.space` phải dùng DNS của Cloudflare và chưa có bản ghi tên `jobs`.
4. Vào `https://jobs.nganpt.space` (user `admin`), mở mục "Profile & import CV", import CV/website,
   kiểm tra profile, rồi bấm "Chạy ngay".

## Chỉnh

- Từ khóa và ngưỡng điểm: `[vars]` trong `wrangler.toml`.
- Thêm nguồn job: thêm một hàm vào `SOURCES` trong `src/index.js`, trả về `{title, company, url, desc, date, tags}`.
- Gói Cloudflare free giới hạn 50 request ra ngoài mỗi lần chạy, nên mỗi ngày xét tối đa 20 job mới.
