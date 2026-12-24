# Sprint 8 — kết quả (giai đoạn 2 bắt đầu: hàng đợi đăng bài và bộ kết nối TikTok)

App TikTok chưa đăng ký, nên sprint này dựng phần kiểm thử được không cần tài khoản: hàng đợi, bộ kết nối outbox, và
bộ kết nối TikTok viết theo tài liệu chính thức, kiểm bằng một máy chủ giả lập đúng hợp đồng.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| P2-4 `rk publish add\|list\|run` | xong | `publish/queue.json` (ghi qua file tạm rồi đổi tên); trạng thái queued → sent → inbox/posted/failed; thử lại tối đa 3 lần khi lỗi tạm thời |
| Bộ kết nối `outbox` (mặc định) | xong | Không có `--live` thì không gửi gì: chép video và đúng nội dung sẽ gửi vào `publish/outbox/<id>/` |
| P2-1 bộ kết nối TikTok | xong (chưa chạy với TikTok thật) | creator info, khởi tạo hộp thư nháp hoặc đăng thẳng (`FILE_UPLOAD`), tải lên theo khối (`Content-Range`, 206/201), lấy trạng thái, làm mới token |
| Không đăng trùng | xong | `publish_id` được ghi xuống đĩa ngay sau khi khởi tạo, trước khi tải lên; lần chạy sau chỉ hỏi trạng thái |
| Nhãn AI | xong | `is_aigc` lấy từ cảnh báo `ai-label` của `rk export` |

## Hợp đồng TikTok đã áp dụng (đọc 2026-12-24)

- Lỗi nằm ở `error.code` (`ok` khi thành công); có lỗi trả HTTP 200 (ví dụ `spam_risk_too_many_posts` ở creator info).
- Đăng thẳng: `post_info` gồm `privacy_level` (phải có trong `privacy_level_options` của tài khoản), `brand_content_toggle`,
  `brand_organic_toggle` (bắt buộc), `is_aigc`; app chưa qua audit chỉ được `SELF_ONLY`
  (`unaudited_client_can_only_post_to_private_accounts`). Hộp thư nháp: chỉ `source_info`, không có chú thích.
- Tải lên: khối 5–64 MB (khối cuối tới 128 MB, gánh phần dư), file ≤ 64 MB gửi một khối; `upload_url` sống 1 giờ.
- Trạng thái: `PROCESSING_UPLOAD`, `SEND_TO_USER_INBOX`, `PUBLISH_COMPLETE`, `FAILED` (+ `fail_reason`); id bài đăng ở
  `publicaly_available_post_id` (viết đúng như API), là danh sách số int64.
- Token: access token 2 giờ, refresh token đổi mới sau mỗi lần làm mới (form `x-www-form-urlencoded`).
- Giới hạn: khởi tạo 6 lần/phút, creator info 20 lần/phút, status 30 lần/phút mỗi token.

Nguồn: tài liệu Content Posting API và OAuth trên developers.tiktok.com (direct post, query creator info, media transfer
guide, get post status, upload video, user access token management).

## Lỗi tìm ra nhờ máy chủ giả lập

Id bài đăng của TikTok là số int64 (khoảng 7,3·10¹⁸), vượt mức JavaScript giữ chính xác (2^53): `JSON.parse` làm tròn
`7300000000000000001` thành `7300000000000000000`. Đã đọc mọi số nguyên từ 16 chữ số thành chuỗi trước khi phân tích.

## Chạy thật (outbox)

Thư mục xuất TikTok của bản nháp muse_1: từ chối khi `post.md` còn TODO; điền xong thì bài đến giờ vào outbox, bài hẹn
5/1/2027 vẫn chờ; `request.json` đúng thân lệnh khởi tạo hộp thư và chú thích "Bạn đang hỏi AI sai cách? … #ai #chatgpt #meoai".

## Chưa làm / cần tài khoản

- Luồng OAuth lấy token lần đầu (trang đăng nhập, PKCE): cần app TikTok đã đăng ký và redirect URI. Hiện token đặt qua
  biến môi trường hoặc tệp token.
- Chưa chạy với TikTok thật. Khi có app: đặt token, `rk publish run --live` với một bài nháp riêng tư trước.
- Instagram Reels và YouTube Shorts: chưa có bộ kết nối trực tiếp, đi qua outbox (đăng tay).
- Lấy số liệu sau khi đăng (P2-6, P2-7): sprint sau.

## Kiểm tra

`npm run check:kit`: 15 file test, 91 test đạt; typecheck, eslint sạch.
