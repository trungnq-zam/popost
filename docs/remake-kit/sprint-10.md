# Sprint 10 — kết quả (giai đoạn 2 xong: Reels, Shorts, nhãn AI)

Ba hạng mục còn lại của giai đoạn 2. Chưa có tài khoản Meta hay Google, nên hai bộ kết nối được viết theo tài liệu chính
thức (đọc 2026-12-24) và kiểm bằng máy chủ giả lập đúng hợp đồng; phần C2PA chạy với c2patool thật.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| P2-2 bộ kết nối Instagram Reels | xong (chưa chạy với Instagram thật) | container `REELS` resumable → tải lên `rupload` (`Authorization: OAuth`, `offset`, `file_size`) → `status_code` → `media_publish` → permalink; kiểm hạn mức 24 giờ và 300 MB; tải tiếp từ `bytes_transferred` khi đứt |
| P2-3 bộ kết nối YouTube Shorts | xong (chưa chạy với YouTube thật) | `videos.insert` resumable: phiên (200 + `Location`) → `PUT` (201); đứt hoặc 5xx thì hỏi `bytes */N` (308 + `Range`) và gửi phần còn lại; phiên hết hạn (404) thì mở phiên mới |
| P2-5 nhãn nội dung AI | xong | trường của nền tảng khi có; còn lại là lời nhắc có xác nhận; C2PA gắn vào file xuất |
| Số liệu Reels, Shorts (mở rộng P2-6) | xong (chưa chạy thật) | insights của Reel do rk đăng, `followers_count`; `videos.list` (50 id/lần), `channels.list` |

## Nhãn AI theo từng đường đăng

| Đường đăng | Cách gắn nhãn |
| --- | --- |
| TikTok đăng thẳng | `is_aigc` (API) |
| TikTok nháp vào hộp thư | lời nhắc: thân lệnh nháp không mang `post_info`, người đăng bật "AI-generated content" khi hoàn tất trong app |
| Reels | `is_ai_generated` (API); nếu API từ chối trường này với resumable upload thì tạo lại container không có nó, chuyển thành lời nhắc |
| Shorts | `status.containsSyntheticMedia` (API) |
| Outbox (đăng tay) | lời nhắc |

Lời nhắc được ghi nhận bằng `rk publish confirm <bài> --ai-label`. `rk publish list`, `rk publish run` và `rk report` nêu
các bài có clip AI chưa xác nhận: mọi bài có cảnh AI đều có nhãn qua API hoặc lời nhắc đã được xác nhận (tiêu chí của P2-5).

## Content Credentials (C2PA)

- `rk export` gắn manifest vào video có clip AI trước khi chép cho từng nền tảng, rồi đọc lại để kiểm.
- Hành động `c2pa.created` với IPTC `compositeSynthetic` ("Composite including generative AI elements"). Mã
  `compositeWithTrainedAlgorithmicMedia` nghĩa là "Edited using Generative AI" (inpainting…), `trainedAlgorithmicMedia`
  là ảnh do model tạo hoàn toàn: cả hai không đúng với một bản remake ghép đồ hoạ, chữ và clip.
- c2patool 0.29.1 (Homebrew) ký MP4 bằng chứng chỉ thử khi chưa cấu hình khoá: manifest hợp lệ (`Valid`) nhưng người ký
  "untrusted". Khoá riêng cấu hình trong settings của c2patool; rk không cầm khoá.
- Không có c2patool: cảnh báo kèm lệnh cài, video giữ nguyên. `--no-c2pa` để bỏ. `rk doctor` hiện c2patool (tuỳ chọn).

## Hợp đồng đã áp dụng (đọc 2026-12-24)

- Instagram (Facebook Login for Business, v27.0): resumable upload là đường duy nhất cho file trên máy; container hết hạn
  sau 24 giờ; hỏi trạng thái mỗi phút, tối đa 5 phút (rk hỏi một lần mỗi lần chạy, lần chạy sau đi tiếp); giới hạn 50 bài
  qua API mỗi 24 giờ (trang tổng quan ghi 100, endpoint `content_publishing_limit` báo 50); Reel 3 giây–15 phút, ≤ 300 MB.
  Lỗi `{ error: { message, type, code, error_subcode, is_transient, fbtrace_id } }`. Container đã `PUBLISHED` thì không
  đăng lại.
- YouTube: tiêu đề ≤ 100 ký tự, mô tả ≤ 5.000, thẻ tổng ≤ 500, không có `<` `>`; `containsSyntheticMedia` thêm ngày
  30/10/2024; `videos.insert` 1 đơn vị (nhóm riêng, 100 lần/ngày); từ 2/11/2026 dự án chưa xác minh không còn bị ép
  private; số liệu trong `statistics` là chuỗi; `subscriberCount` làm tròn 3 chữ số có nghĩa.

## Chưa làm / chưa xác nhận

- Chạy thật với Instagram và YouTube: cần app và token (`docs/remake-kit/instagram-youtube-setup.md`).
- Làm mới token dài hạn của Instagram: trang tài liệu không đọc được; token hết hạn thì tạo mới.
- `ig_reels_avg_watch_time`: Meta không ghi đơn vị, nên thời gian xem vẫn nhập tay.
- Shorts: tài liệu API không định nghĩa Shorts (không có trường riêng); độ dài tối đa của Short kiểm bằng preset của
  `rk export`.

## Kiểm tra

`npm run check:kit`: 19 file test, 133 test đạt (có test tích hợp với video mẫu và với c2patool thật; trên CI không có
c2patool thì hai test đó tự bỏ qua); typecheck, eslint sạch.
