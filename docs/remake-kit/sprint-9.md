# Sprint 9 — kết quả (số liệu sau khi đăng và báo cáo so với video mẫu)

Giai đoạn 2 khép lại phần "đăng → đo": mỗi bài trong hàng đợi có bảng số liệu theo ngày, và một trang HTML so nó với
video mẫu. App TikTok vẫn chưa đăng ký, nên phần lấy số tự động được viết theo tài liệu và kiểm bằng máy chủ giả lập;
phần nhập tay dùng được ngay cho mọi nền tảng.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| P2-6 `rk metrics list\|ref\|add\|link` | xong | `metrics/metrics.json` theo thư mục làm việc (ghi qua file tạm rồi đổi tên); bài quá 24 giờ chưa có số mới hiện `CẦN ĐỌC SỐ` |
| P2-6 `rk metrics fetch [--live]` (TikTok) | xong (chưa chạy với TikTok thật) | Display API: số liệu video (`video.list`), số follower (`user.info.stats`), tối đa 20 id mỗi lần; tự gắn id cho bản nháp đã hoàn tất trong app; không có `--live` thì chỉ in yêu cầu sẽ gửi |
| P2-7 `rk report` | xong | `report/index.html` (xếp theo chỉ số so với mẫu, so biến thể), `report/<bài>.html`, `report/report.json` |
| Thời gian xem trung bình | nhập tay | API hiển thị của TikTok không trả trường này: `rk metrics add --avg-watch S` |

## Cách tính

- Tương tác = (thích + bình luận + chia sẻ) ÷ lượt xem.
- Chỉ số so với mẫu = (lượt xem ÷ follower của bài) ÷ (lượt xem ÷ follower của video mẫu). 1,00× là đi xa đúng như
  video mẫu so với tập follower của nó.
- Lần đọc không có số follower dùng số gần nhất đã biết trên cùng nền tảng (không lấy số TikTok cho Reels).
- "Ngày d" là lần đọc đầu tiên từ d ngày (trừ 3 giờ) đến trước d + 1 ngày, để một lần đọc hằng ngày vào khoảng giờ đăng
  được tính đúng ngày.
- Hai lần đọc cùng nguồn cách nhau dưới 1 giờ: giữ lần sau (chạy `fetch` hai lần không sinh hai điểm).
- Kiểu mở đầu đoán theo chữ của dòng đầu (câu hỏi, con số, cảnh báo, hứa hẹn, khẳng định): nhãn thô để so các bản với
  nhau, không phải đọc nghĩa.

## Hợp đồng TikTok đã áp dụng (đọc 2026-12-24)

- `POST /v2/video/query/?fields=id,create_time,view_count,like_count,comment_count,share_count`, thân
  `{"filters":{"video_ids":[...]}}`, tối đa 20 id; chỉ trả video của chính tài khoản đã cấp quyền, id là chuỗi.
- `GET /v2/user/info/?fields=follower_count,video_count`; `follower_count` cần `user.info.stats`. Thiếu scope
  (`scope_not_authorized`) thì vẫn ghi số liệu video, kèm ghi chú.
- Lỗi vẫn nằm ở `error.code`; token hết hạn được làm mới một lần như bộ kết nối đăng bài.
- Bản nháp gửi vào hộp thư chưa có id bài đăng: `fetch` hỏi trạng thái một lần; khi đã `PUBLISH_COMPLETE` thì ghi id vào
  hàng đợi và số liệu. Bài đăng tay: `rk metrics link <bài> <link TikTok>`.

## Chạy thử (dữ liệu nhập tay, không gọi TikTok)

Thư mục hàng đợi của bản nháp muse_1 (Sprint 8) với kế hoạch và template của nó: số liệu video mẫu 1.200.000 lượt xem /
300.000 follower, một lần đọc mỗi ngày trong 7 ngày. `rk metrics` cho bảng "ngày 7, 8.000 xem, 10,4% tương tác,
1,94× so với mẫu"; `rk report` viết trang có biểu đồ lượt xem (đường ngang là mức cần để bằng video mẫu: 4.120),
bảng so với mẫu, cấu trúc ("con số: AI 101 giới thiệu" so với "khẳng định: ARECA BOOKING PMS presents", 8 cảnh, 20,3 giây,
mức budget, 3 clip). Đã xem ảnh chụp ở chế độ sáng, tối và bề ngang 390 px (không cuộn ngang; bảng dài cuộn trong khung),
và thử đường dóng + hộp số liệu khi di chuột.

## Chưa làm / cần tài khoản

- Chạy `rk metrics fetch --live` với TikTok thật: cần app có `video.list` (và `user.info.stats`) và token.
- Reels, Shorts: chưa có API, nhập tay.
- Vòng học (P3-5) sẽ đọc `report/report.json`: kiểu mở đầu nào, biến thể nào đi xa hơn.

## Kiểm tra

`npm run check:kit`: 17 file test, 111 test đạt (có test tích hợp với video mẫu); typecheck, eslint sạch.
