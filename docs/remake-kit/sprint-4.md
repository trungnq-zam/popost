# Sprint 4 — kết quả (`rk plan`, lệnh thứ hai của đường tắt)

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| `rk plan [work-dir]` | xong | Cổng chặn (TODO, `elements check`, loại lời nói, `replication check`) → `template save` → `fill.draft.json`, scene khởi đầu, `PLAN.md`, `plan.json` |
| Mức chi phí `--tier free\|budget\|premium` | xong | free: cảnh quay thành scene; budget: gộp cảnh quay liền nhau **cùng bối cảnh**; premium: mỗi cảnh một clip |
| Gộp clip theo bối cảnh (một phần P1-2) | xong | Hai cảnh cùng bối cảnh khi mô tả bố cục trùng ≥ 60% từ (Jaccard); áp dụng cho cả `rk quote` |
| `rk todo` cho cả thư mục làm việc | xong | Thêm: `fill.json` chưa có, `TODO` trong `fill.json`, scene khởi đầu còn dấu `rk-todo` |

## Đo trên bản đọc đã hoàn tất của muse_1 (bản sao)

| Chỉ số | Kết quả |
| --- | --- |
| Thời gian `rk plan` (gồm cổng chặn và `template save`) | 3 giây |
| Kết quả | 3 clip (cảnh 1; cảnh 3–6 iPad; cảnh 7 laptop), 1 cảnh quay màn hình, 1 scene khởi đầu, 7 dòng chữ có giới hạn 37 ký tự Latin và câu gốc |
| Chi phí mức tiết kiệm | 77,9 credits (19 s ở 480p), khớp kế hoạch làm tay |
| `rk plan` → bản nháp (`rk animatic --fill fill.draft.json`) | 3 s + 63 s, 4 clip giữ chỗ, 609 khung |

Trước Sprint 4, cảnh 7 (laptop) bị gộp chung clip với các cảnh iPad chỉ vì liền nhau; nay tách theo bối cảnh, tổng số
giây không đổi.

## Đường tắt sau Sprint 4

```text
rk analyze video.mp4          # 28 s, miễn phí: bản đọc + bản nháp elements + ANALYZE.md
(agent sửa ref/elements.json theo khung hình, hoàn tất replication)   # rk todo ref để kiểm
rk plan                       # 3 s: template + fill.draft.json + PLAN.md
rk animatic --fill fill.draft.json   # ~1 phút: bản nháp có clip giữ chỗ
(agent viết dòng chữ, thiết kế scene, lưu fill.json)                  # rk todo . để kiểm
rk make                       # Sprint 5: yêu cầu clip, báo giá, sinh sau khi người dùng đồng ý
```

## Kiểm tra

`npm run check:kit`: 10 file test, 54 test đạt; typecheck, eslint sạch. Test tích hợp mới: `rk plan --template` trên
template demo của popost rồi `rk animatic --fill fill.draft.json` ra đủ 210 khung.

## Sprint 5 (đề xuất)

`rk make`: từ `fill.json` sạch TODO → danh sách yêu cầu clip (`requests.json`, prompt theo bản đọc và nội dung mới,
khung trống cho dải logo khi có), `popost video inputs show` (một bảng duyệt: prompt, model, giây, credits), dừng chờ
người dùng đồng ý; sau đó `video materials --confirm --max-credits`, `template fill`, `sfx place`, `preflight`, `render`.
