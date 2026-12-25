# Sprint 12 — kết quả (thư viện định dạng)

P3-3: gom template theo chữ ký cấu trúc, để một remake bắt đầu từ định dạng đã làm, không đọc lại video mẫu.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Chữ ký cấu trúc | xong | số cảnh, số dòng chữ, bố cục khung, kiểu hiện chữ (khoá nhóm); thêm giây/cảnh, nguồn hình, vị trí chữ, lời nói, độ dài để so |
| `rk format add\|list\|name\|remove` | xong | thư viện `~/.rk/formats` (`RK_FORMATS`, `--lib`): template, video mẫu, remake mẫu, ảnh bìa; trang `index.html` |
| `rk format match` | xong | so video mới với thư viện từ bản đọc miễn phí; muse_1: 19 giây, 0 credits, khớp 92% với định dạng của chính nó |
| `rk plan --format` | xong | chép template của định dạng vào thư mục mới; muse_1: kế hoạch 1 giây, bản nháp 16 giây, không đọc lại video mẫu |
| Nghiệm thu: 20 định dạng có video mẫu và remake mẫu | 1/20 | cần thêm video mẫu thật (xem cuối trang) |

## Chữ ký cấu trúc

- **Số cảnh**: cảnh dài từ 0,3 giây; cảnh chớp vài khung ở cuối (muse_1 có một cảnh đen 3 khung) không tính.
- **Số dòng chữ**: các beat có hiện chữ của template (`captions.beats`, bỏ beat chỉ nói); với bản đọc là các dòng chữ chèn lên hình.
- **Bố cục khung**, theo lớp hình nội dung lớn nhất của `elements.json`: *toàn khung* (từ 85% khung), *khung trong* (hình nằm
  trong khung hoặc dưới dải thương hiệu, hoặc template có `inset`), *đồ hoạ* (không có lớp hình).
- **Kiểu hiện chữ**, từ lời mô tả `captions.reveal` của người đọc khung hình: từng từ, gõ chữ, mờ dần, trượt/bật, hiện ngay, hiệu
  ứng riêng; cảnh giữ chữ của cảnh trước ("held from shot 7") không tính.
- Khoá nhóm: số cảnh theo khoảng (1, 2–3, 4–6, 7–10, 11+), số dòng theo khoảng (0, 1–2, 3–5, 6–9, 10+), bố cục, kiểu hiện chữ.
  Mã định dạng là `f-` + 6 ký tự băm của khoá.
- Bản đọc miễn phí (rk card, rk analyze) không biết bố cục khung và kiểu hiện chữ: so khớp bỏ hai phần đó. Lời nói chưa đọc
  (template cũ) cũng không bị tính là khác.

## So khớp

Mức giống là trung bình có trọng số: số cảnh và nguồn hình (×2), giây/cảnh và số dòng chữ (×1,5), độ dài, lời nói, vị trí
chữ, bố cục, kiểu hiện chữ (×1 khi cả hai bên có). Từ 85% là **khớp** (lập kế hoạch từ định dạng), từ 70% **gần giống** (lập
từ định dạng rồi sửa phần khác), dưới đó **khác** (đọc video, `rk plan`, rồi `rk format add`).

| So | Mức giống | Khác ở đâu |
| --- | --- | --- |
| muse_1 (bản đọc miễn phí) với template muse_1 | 92% | 11 dòng chữ so với 7 (bản đọc đếm cả chữ tiêu đề); 7 clip so với 6 clip, 1 quay màn hình |
| muse_1 (bản đọc) với template demo của popost | 51% | nguồn hình, số cảnh, số dòng, độ dài |
| template muse_1 với template demo | 50% | như trên, và khung trong so với toàn khung |

## Chạy thử (thư viện trong scratchpad)

- `rk format add <thư mục remake muse_1> --remake draft-preview.mp4`: mẫu `muse-1-quang-cao-app-e634`, định dạng
  `f-c07a93` (7–10 cảnh · 6–9 dòng · khung trong · hiệu ứng riêng). Remake mẫu ở đây là **bản nháp 0 đồng** của Sprint 4
  (clip giữ chỗ), chưa phải bản remake hoàn chỉnh: bản hoàn chỉnh cần khoảng 79 credits.
- `rk format add skills/popost/references/video-examples/template-demo`: định dạng thứ hai (4–6 cảnh · 3–5 dòng · toàn khung),
  thiếu video mẫu và remake mẫu (repo không chứa video).
- `rk format match muse_1.mp4`: 19 giây, đọc trên máy, 0 credits.
- `rk plan <thư mục mới> --format f-c07a93 --tier free`: 1 giây, 7 scene khởi đầu, 7 dòng chữ cần viết; `rk animatic`: 16
  giây, 609 khung; dải chữ đặt đúng chỗ của video mẫu.
- Trang thư viện không cuộn ngang ở bề ngang 390 px; video mẫu dùng ảnh bìa, remake hiện khung ở giây 0,5.

## Còn thiếu cho nghiệm thu

- 19 định dạng nữa, mỗi cái có video mẫu thật và một remake. Trên máy chỉ có muse_1. Nguồn: bộ video thử chuẩn còn thiếu 4
  video (người nói vào camera, sản phẩm, motion design, carousel), video đứng đầu của `rk radar`, hoặc video bạn chọn.
- Remake mẫu mức 0 đồng làm được với định dạng chỉ có đồ hoạ và quay màn hình; định dạng có cảnh quay cần credits.

## Kiểm tra

`npm run check:kit`: 22 file test, 163 test đạt (có test tích hợp `rk plan --format` với popost thật trên template demo);
typecheck, eslint sạch.
