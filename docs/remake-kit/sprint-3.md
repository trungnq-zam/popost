# Sprint 3 — kết quả (giai đoạn 1 bắt đầu: `rk analyze`)

Mục tiêu: lệnh đầu của "đường tắt 3 lệnh" (P1-1). Từ một file video ra thư mục làm việc có bản đọc của popost, bản nháp
elements, hợp đồng replication khởi tạo và một trang tóm tắt; không tốn phí.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| `rk analyze <video>` | xong | `describe` chỉ phần miễn phí (`--no-sound-analysis`; nếu popost vẫn đòi tính phí thì đọc lại với `--no-speech`), tự gắn trình đọc chữ Vision, `replication init`, `elements.draft.json`, `ANALYZE.md`, `analyze.json` |
| `rk analyze <link>` | xong (chỉ báo giá) | Gọi `popost link quote`, exit 3, hướng dẫn cách miễn phí (tải file) và cách có phí (`link parse --confirm --max-credits`) |
| Lọc dòng chữ chèn lên hình | xong | Độ rộng ≥ 30% khung, cao ≥ 3,5%, đọc ≥ 2 lần, nằm ≥ 40% thời gian cảnh, cùng hàng lề trái (hoặc tâm) trong ±0,06; gán theo cảnh trùng lâu nhất |
| `rk todo <ref>` | xong | Cổng chặn: còn `TODO` là exit 1 |

## Đo trên muse_1.mp4 (20,3 s)

| Chỉ số | Kết quả |
| --- | --- |
| Thời gian `rk analyze` | 28 giây |
| Dòng chữ chèn lên hình tìm đúng | 11/11, không lẫn chữ giao diện (loại được "$ Move this booking?", "Price will change for this move", tên khách trên lịch) |
| Chữ OCR được làm sạch | "drag & drop callendar,.o." → "drag & drop callendar" (lỗi chính tả "callendar" vẫn để agent sửa) |
| Chỗ TODO agent còn phải điền | 68 (job, layout, look, content, hộp khung, kiểu hiện chữ…) |

So với phiên remake tay: 11 dòng chữ, thời gian, kiểu cắt, màu nền và hộp chữ trước đây phải gõ tay từ ảnh, giờ đã có sẵn.

## Phát hiện

- `popost video elements check` cho qua (`ok: true`, chỉ cảnh báo) một elements.json còn nguyên chữ TODO. Vì vậy có
  `rk todo`, và `rk plan` (Sprint 4) sẽ từ chối chạy khi còn TODO.
- Dự đoán "Most likely" của popost sai ở cảnh quay cận tay cầm (gọi là "recording of a page", "designed picture").
  rk chỉ tin dự đoán khi camera đo được là đứng yên; ước tính trong ANALYZE.md ghi rõ là thô (muse_1: 0 / 86,1 /
  267 credits, so với 0 / 77,9 / 231,4 khi tính từ template đã sửa, vì cảnh quay màn hình chưa được nhận ra).
- Bộ đọc chữ lấy mẫu khoảng 0,2 s một lần nên một dòng có thể được ghi bắt đầu vài khung trước lần cắt; gán dòng theo cảnh
  trùng lâu nhất thay vì theo khung bắt đầu.

## Kiểm tra

`npm run check:kit`: 8 file test, 41 test đạt; typecheck, eslint sạch. Test tích hợp mới vẽ một video 2 cảnh có chữ
(quay bằng `popost video capture`), chạy `rk analyze` thật; trên macOS kiểm thêm 2 dòng chữ được điền sẵn.

## Sprint 4 (đề xuất)

`rk plan`: từ `ref/elements.json` đã sửa (không còn TODO) → `template save`, gợi ý fill (footage cho cảnh quay, capture
cho cảnh màn hình, scene cho đồ hoạ, dòng chữ mới theo giới hạn ký tự), `rk quote` theo template và `rk animatic`.
