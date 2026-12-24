# Đăng ký app TikTok để đăng bài qua API (chuẩn bị cho P2-1)

Làm ngay từ Sprint 1 vì audit của TikTok mất thời gian và không công bố tiêu chí. Việc này cần tài khoản của bạn, không
tự động hoá được.

1. Vào [TikTok for Developers](https://developers.tiktok.com/), đăng nhập, tạo một app (loại Web/Desktop).
2. Thêm sản phẩm **Login Kit** (OAuth) và **Content Posting API**; trong Content Posting API bật **Direct Post**.
3. Khai báo scope cần dùng: `user.info.basic`, `video.upload`, `video.publish`; để `rk metrics fetch --live` đọc số liệu thì thêm `video.list` (lượt xem, thích, bình luận, chia sẻ của video của chính tài khoản) và `user.info.stats` (số follower, dùng cho chỉ số so với video mẫu). Thiếu `user.info.stats` thì số liệu vẫn đọc được, chỉ số tương đối dùng số follower nhập tay gần nhất.
4. Điền redirect URI cho máy cục bộ (ví dụ `http://127.0.0.1:8977/tiktok/callback`), điều khoản và chính sách
   quyền riêng tư; chuẩn bị video demo luồng đăng bài (giao diện phải cho người dùng chọn quyền riêng tư và tuỳ chọn
   tương tác trước khi đăng, theo [Content Sharing Guidelines](https://developers.tiktok.com/docs/en/content-sharing-guidelines)).
5. Gửi app review, sau đó gửi **audit cho Content Posting API**. Trước khi qua audit, bài đăng qua API chỉ ở chế độ riêng
   tư ([tài liệu](https://developers.tiktok.com/docs/en/content-posting-api-overview)).
6. Lưu `client_key` và `client_secret` trong kho mật khẩu của máy hoặc biến môi trường (`RK_TIKTOK_CLIENT_KEY`,
   `RK_TIKTOK_CLIENT_SECRET`); **không** commit, không dán vào chat.

Giới hạn cần nhớ khi thiết kế hàng đợi (P2-4): khởi tạo Direct Post khoảng 6 yêu cầu/phút; mỗi tài khoản người tạo
khoảng 15 bài/ngày, dùng chung cho mọi app đăng vào tài khoản đó
([Direct Post reference](https://developers.tiktok.com/docs/en/content-posting-api-reference-direct-post)).
Kiểm tra lại các con số này khi bắt đầu giai đoạn 2.
