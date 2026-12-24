# Sprint 6 — kết quả (`rk export`: preset nền tảng và cảnh báo quyền sử dụng)

Gộp P1-7 (preset xuất theo nền tảng) và P1-8 (cảnh báo quyền sử dụng) vào một lệnh, vì cả hai phục vụ bước đăng bài.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| `rk export <video> --platform tiktok\|reels\|shorts\|all` | xong | Thư mục `export/<nền tảng>/`: video, `cover.jpg`, `captions.srt`, `post.md`, `checks.json` |
| Độ dài, khung, độ phân giải | xong | Lỗi khi vượt giới hạn cứng hoặc không phải 9:16; cảnh báo khi quá ngưỡng đề xuất, dưới 1080×1920, không có tiếng |
| Chữ lấn vùng giao diện | xong | Đọc chữ trên khung hình bản render (trình đọc chữ Vision), báo từng dòng nằm ngoài vùng an toàn và phía bị lấn |
| Nhạc gốc của video mẫu | xong | Từ `music-plan.json` của project |
| Chữ của video mẫu còn sót | xong | Từ dấu thương hiệu (watermark) và dòng chữ của bản đọc video mẫu, so với chữ đọc được trên bản remake |
| Nhãn nội dung AI | xong | Khi project có clip sinh (biên nhận `.material.json`) |
| `captions.srt` | xong | Từ track caption của `video.json`, thời điểm tính theo đoạn |

## Vùng an toàn và giới hạn (ước lượng)

Lấy từ hướng dẫn của bên thứ ba (2026); các nền tảng công bố vùng an toàn chủ yếu cho quảng cáo và hay đổi giao diện.
`--safe trên,phải,dưới,trái` để ghi đè; luôn xem thử trên app.

| Nền tảng | Lề px (trên / phải / dưới / trái) trên 1080×1920 | Độ dài |
| --- | --- | --- |
| TikTok | 108 / 120 / 320 / 60 | tải lên tối đa 60 phút; cảnh báo trên 10 phút |
| Instagram Reels | 210 / 84 / 310 / 0 | tối đa 20 phút; cảnh báo trên 3 phút (không còn được đề xuất cho người lạ) |
| YouTube Shorts | 120 / 96 / 300 / 0 | tối đa 3 phút |

## Chạy thật

| Phép thử | Kết quả |
| --- | --- |
| Bản nháp video AI muse_1 (20,3 s) | 19 giây; Reels: "AI 101" trong dải logo lấn vùng tên tài khoản phía trên; TikTok: dòng "hỏi tiếp, đừng dừng" chạm lề phải (cột nút) và các chữ PLACEHOLDER của bản nháp; nhạc gốc được báo; `.srt` đúng 7 dòng, giữ xuống dòng |
| Chính video mẫu Areca | báo đúng chữ cũ còn sót: areca, booking, drag, drop, calendar… |

## Giới hạn đã biết

- Vùng an toàn là hình chữ nhật: cột nút bên phải của TikTok chỉ chiếm nửa dưới, nên chữ ở góc trên bên phải có thể bị báo thừa.
- Không có trình đọc chữ (Linux chưa có adapter RapidOCR) thì bỏ qua kiểm vùng an toàn và chữ còn sót, và nói rõ trong kết quả.
- Không nhận diện khuôn mặt người thật của video mẫu: vẫn là mục trong danh sách kiểm của `post.md`.

## Kiểm tra

`npm run check:kit`: 12 file test, 70 test đạt; typecheck, eslint sạch. Test tích hợp mới: video vẽ sẵn có một dòng chữ
dưới thanh mô tả của TikTok; `rk export` xuất đủ file và (macOS) báo đúng dòng đó, không báo dòng nằm trong vùng an toàn.
