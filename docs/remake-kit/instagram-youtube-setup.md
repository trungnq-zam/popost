# Kết nối Instagram Reels và YouTube Shorts (`rk publish run --live`, `rk metrics fetch --live`)

Tài liệu chính thức đọc ngày 2026-12-24 (Instagram Platform v27.0, YouTube Data API v3). `rk` không có trang đăng nhập:
token lấy một lần theo các bước dưới đây rồi đặt qua biến môi trường hoặc tệp token trong `~/.rk` (quyền 600).
Không dán token vào chat, không commit.

## Instagram Reels

1. Tài khoản Instagram **chuyên nghiệp** (Business hoặc Creator) gắn với một Trang Facebook.
2. Tạo app trên developers.facebook.com, thêm sản phẩm Instagram với **Facebook Login for Business**. Đây là đường duy
   nhất cho phép tải file từ máy lên (resumable upload); đường Instagram Login chỉ nhận video có địa chỉ công khai.
3. Quyền: `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`; thêm `instagram_manage_insights` để
   `rk metrics fetch` đọc số liệu. Đăng cho tài khoản ngoài nhóm vai trò của app cần qua App Review.
4. Lấy access token của người dùng và id tài khoản Instagram (`instagram_business_account` của Trang), rồi:

   ```bash
   export RK_IG_ACCESS_TOKEN=...   RK_IG_USER_ID=...
   # hoặc ~/.rk/instagram-token.json: { "access_token": "...", "ig_user_id": "..." }
   ```

5. Giới hạn đã áp dụng: 50 bài đăng qua API mỗi 24 giờ (`content_publishing_limit`), container hết hạn sau 24 giờ,
   Reel MP4/MOV 3 giây–15 phút, tối đa 300 MB, H.264/HEVC, 23–60 khung/giây.
6. Nhãn AI: `is_ai_generated` trên container. Danh sách tham số của resumable upload không ghi trường này; nếu API từ
   chối, `rk` tạo lại container không có nó và nhắc bật "AI info" trong app (`rk publish confirm <bài> --ai-label`).
7. API không có bản nháp: chỉ bài `--mode direct` được đăng qua API; bài `--mode draft` ở lại outbox để đăng tay.

Chưa làm: làm mới token dài hạn (trang tài liệu về việc này không đọc được ngày 2026-12-24). Token hết hạn thì tạo token
mới và ghi đè.

## YouTube Shorts

1. Dự án Google Cloud, bật **YouTube Data API v3**, cấu hình màn hình đồng ý OAuth, tạo OAuth client.
2. Scope: `https://www.googleapis.com/auth/youtube.upload`; thêm `https://www.googleapis.com/auth/youtube.readonly` cho
   `rk metrics fetch`. Lấy refresh token với `access_type=offline`.
3. Đặt token:

   ```bash
   export RK_YT_ACCESS_TOKEN=...  RK_YT_REFRESH_TOKEN=...  RK_YT_CLIENT_ID=...  RK_YT_CLIENT_SECRET=...
   # hoặc ~/.rk/youtube-token.json: { "access_token": "...", "refresh_token": "..." } (rk ghi lại khi làm mới)
   ```

4. Hạn mức: `videos.insert` tốn 1 đơn vị trong nhóm riêng (mặc định 100 lần tải lên mỗi ngày); `videos.list` và
   `channels.list` 1 đơn vị trong hạn mức 10.000 đơn vị/ngày. Từ 2/11/2026, video từ dự án chưa xác minh không còn bị
   ép ở chế độ riêng tư.
5. Không có trường riêng cho Shorts: video dọc đi lên như một Short. `--mode draft` tải lên ở chế độ `private` (mở
   YouTube Studio để công khai); `--mode direct --privacy public|unlisted|private`.
6. Nhãn AI: `status.containsSyntheticMedia` (khai báo nội dung được chỉnh sửa hoặc tạo ra trông như thật).

## Kiểm thử không cần tài khoản

Không có `--live` thì không gửi gì: `rk publish run` chép video và đúng thân yêu cầu sẽ gửi vào `publish/outbox/<bài>/`,
`rk metrics fetch` in các yêu cầu. Bộ test chạy cả hai bộ kết nối với máy chủ giả lập theo đúng hợp đồng trên
(`packages/remake-kit/tests/meta-mock.ts`, `youtube-mock.ts`).
