# Sprint 11 — kết quả (giai đoạn 3 bắt đầu: radar xu hướng và thẻ phân tích nhanh)

Hai việc ở đầu vòng lặp tăng trưởng: chọn video mẫu theo số liệu (P3-1), rồi xem nhanh một video có đáng và có dễ
remake không (P3-2), không tốn credits.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| P3-2 `rk card` | xong | thẻ từ bản đọc miễn phí trên máy; muse_1 (20,3 s) 22 giây, 0 credits; chạy lại trên thư mục đã đọc 0,5 giây |
| P3-1 `rk radar add\|top\|cards` | xong | CSV, danh sách link, PostBundle; điểm = lượt xem ÷ follower, tăng/ngày; top 20 mỗi ngách theo tuần ISO |
| Nguồn My Inspirations | chưa làm được | popost không có lệnh hay endpoint công khai để liệt kê My Inspirations; không đoán endpoint riêng của server |

## Thẻ phân tích nhanh (P3-2)

- Đọc bằng `rk analyze` không có `--max-credits`: trình đọc chữ và bộ nghe lời cục bộ, bỏ phân tích âm thanh có phí;
  nếu popost vẫn đòi trả phí cho phần chép lời thì đọc không có lời nói. Không bao giờ trừ credits.
- Thẻ gồm: dòng chữ mở đầu và kiểu của nó (câu hỏi, con số, cảnh báo, hứa hẹn, khẳng định) cùng lúc nó hiện; số cảnh,
  giây/cảnh, lần cắt/10 s, cảnh ngắn và dài nhất, kiểu chuyển cảnh; chữ trên hình (số dòng, độ dài trung bình, vùng của
  khung, cỡ chữ); loại lời nói; độ khó và lý do; chi phí remake 3 mức theo giá model hiện tại.
- Độ khó: **khó** khi có người nói trước ống kính (clip phải nói đúng lời) hoặc từ 4 cảnh quay cần clip; **vừa** khi có
  cảnh quay cần clip hoặc lời dẫn (cần giọng đọc); **dễ** khi chỉ có đồ hoạ và quay màn hình (làm được ở mức 0 đồng).
- Nguồn hình từng cảnh và chi phí là ước tính từ số đo (như ANALYZE.md): với muse_1 thẻ đoán 7 cảnh cần clip (87 credits
  mức tiết kiệm), bản đọc đã sửa theo khung hình có 6 cảnh quay và 1 cảnh màn hình (79 credits).
- Ảnh trên thẻ là khung hình lúc dòng chữ mở đầu hiện (`popost video look`), không phải tấm ghép `ref/opening.jpg`.

## Radar xu hướng (P3-1)

- Một video là một địa chỉ đã chuẩn hoá (bỏ query theo dõi; YouTube giữ `v=`); mỗi lần đo là một mốc thời gian.
- Điểm = lượt xem ÷ follower của tài khoản đăng ở lần đo gần nhất có cả hai số. Tăng = lượt xem thêm mỗi ngày giữa hai lần
  đo cách nhau ít nhất 1 giờ.
- Một video thuộc tuần theo ngày đăng; không có ngày đăng thì theo lần đo gần nhất. Video không có số follower vẫn được
  liệt kê, xếp sau, theo lượt xem.
- PostBundle của `popost link parse` có lượt xem, thích, tác giả, ngày đăng và file video nhưng không có số follower:
  `--followers N` khi thêm, hoặc thêm một dòng CSV.
- `rk radar cards` tạo thẻ cho video đứng đầu có file trên máy; trang top hiện kiểu mở đầu, số cảnh, độ khó, chi phí
  của thẻ và liên kết tới nó.

## Chạy thử

- `rk card` trên muse_1: 22 giây, số dư trước và sau đều 0 (vốn là 0; phần không tốn credits nằm ở cách đọc ở trên).
- Radar với số liệu tự đặt (một CSV 5 dòng, một bundle trỏ tới muse_1): xếp đúng theo điểm, tăng +60.000/ngày cho video
  có hai lần đo, `rk radar cards` tạo thẻ thật trong 22,1 giây; trang top không cuộn ngang ở bề ngang 390 px.

## Kiểm tra

`npm run check:kit`: 21 file test, 148 test đạt (có test tích hợp với video mẫu và một video vẽ bằng `popost video capture`); typecheck, eslint sạch.
