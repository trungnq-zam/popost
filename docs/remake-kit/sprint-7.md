# Sprint 7 — kết quả (brand kit và nhiều biến thể: hết giai đoạn 1)

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| P1-3 `rk brand init` / `rk brand apply` | xong | `brand.json`: tên, tagline, CTA, logo (ảnh trong project), màu chữ, font. `apply` điền vào slot `brand`/`brand-name`/`tagline`/`cta` và `<img data-slot="logo">` (đường dẫn tính từ file scene) của scene và overlay; đặt `captionColor`, `captionOutline`; cài font; giữ `fill.json.bak` |
| P1-4 `rk variants` | xong | `variants.json`: đổi dòng chữ theo số thứ tự, slot theo số cảnh; mỗi bản: bản sao project, `template check`, fill, `sfx place`, `preflight`, render; ảnh so sánh ở dòng chữ đầu |
| Không tốn credits | xong | Biến thể dùng lại đúng clip đã có; từ chối khi còn clip giữ chỗ (nhận diện bằng sha256) |

## Chạy thật trên bản sao project video AI muse_1

| Bước | Kết quả |
| --- | --- |
| `rk brand apply` | Điền "AI 101" / "DÙNG AI CHO ĐÚNG" vào overlay của 7 cảnh, đặt màu chữ, cài Be Vietnam Pro |
| `rk variants` (2 bản) | hook-a "Bạn đang hỏi AI sai cách?", hook-b "3 giây để AI hiểu đúng ý bạn" + câu chốt "Hỏi đủ ý, / AI làm đúng ý"; 2 MP4 trong 94 giây, ảnh so sánh; không gọi model |
| Dung lượng | mỗi biến thể là một bản sao project: khoảng 16 MB với muse_1 (clip thật dài hơn sẽ lớn hơn) |

## Giới hạn đã biết

- Thương hiệu chỉ điền được vào scene có sẵn slot `brand`/`tagline`/`cta`/`logo`; màu nền và màu nhấn trong CSS của scene vẫn do
  agent viết (chưa có slot màu).
- Biến thể sao chép cả project (gồm clip); dùng liên kết cứng để tiết kiệm dung lượng là việc sau.
- Câu mở đầu dài được engine tự ngắt dòng; muốn ngắt theo ý thì viết `\n` trong `variants.json`.

## Kiểm tra

`npm run check:kit`: 14 file test, 79 test đạt; typecheck, eslint sạch. Test tích hợp mới: template demo → plan → brand
(scene có `data-slot="brand"`) → make (bộ sinh giả) → 2 biến thể render được, có ảnh so sánh.

## Giai đoạn 1 sau Sprint 7

Đã có đủ: đường tắt 3 lệnh (P1-1), mức chi phí (P1-2), brand kit (P1-3), biến thể (P1-4), preset nền tảng (P1-7), cảnh báo quyền
sử dụng (P1-8). Còn lại của giai đoạn 1 là hai đề xuất gửi upstream (P1-5 chữ theo từng dòng, P1-6 kéo thả khi quay màn hình),
đã viết sẵn trong `proposals/`. Tiếp theo theo roadmap là giai đoạn 2: đăng bài và lấy số liệu (cần app TikTok đã đăng ký).
