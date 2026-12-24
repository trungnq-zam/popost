# Sprint 2 — kết quả (hoàn tất giai đoạn 0)

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Merge PR #1 (Sprint 1) | xong | Merge commit `b0820cb`; `editor`, `skill`, `kit (ubuntu)` đạt; job macOS treo trong hàng đợi hơn 20 phút (không có runner macOS), đã huỷ |
| CI: job macOS không chặn PR | xong | `remake-kit.yml`: Ubuntu mỗi push/PR; macOS chỉ khi chạy tay (`workflow_dispatch`) |
| P0-4 `rk setup [--yes]` | xong | Build trình đọc chữ Vision, chuẩn bị bộ nghe lời thoại light; không `--yes` thì chỉ báo |
| P0-6 `rk quote` | xong | 3 mức từ giá trực tiếp; trên muse_1: 0 / 77,9 / 231,4 credits (Seedance 2 Mini) |
| P0-5 `rk animatic` | xong | Trên bản sao remake muse_1: 2 clip giữ chỗ, bản nháp 609 khung trong 66 giây (render không cache) |
| P0-7 giải thích dịch vụ | xong từ Sprint 1 | Trong `rk doctor` |

Kiểm tra: `npm run check:kit` 6 file test, 28 test đạt (typecheck, eslint sạch). Test tích hợp `animatic` render thật
template demo của popost (360×640, 210 khung) và đọc lại bằng `popost video probe`.

## So với KPI sau giai đoạn 0

| KPI | Mục tiêu G0 | Đo được |
| --- | --- | --- |
| Thời gian từ fill đến video nháp | — (P0-5: dưới 3 phút) | 66 giây |
| Đọc video mẫu (`describe`, cục bộ, không cache) | — | 27 giây (Sprint 1) |
| Số lệnh người dùng tự chạy | ≤ 15 | doctor, setup, describe, (agent viết elements, fill), template save, quote, animatic: còn phụ thuộc agent ở bước viết `elements.json` và `fill.json`, việc của P1-1 |

## Ghi chú

- `rk quote` chỉ gộp các cảnh quay **liền nhau** ở mức tiết kiệm. Gộp các cảnh cùng bối cảnh nhưng không liền nhau (như
  laptop ở cảnh 1 và 7 của muse_1, mà bản tay đã gộp) cần biết bối cảnh: để cho P1-2.
- Giá lấy trực tiếp mỗi lần chạy; mức "cao cấp" dùng độ phân giải cao nhất của model đang chọn (Seedance 2 Mini: 720p).
