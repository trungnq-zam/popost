# Sprint 5 — kết quả (`rk make`: đủ "đường tắt 3 lệnh")

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Merge PR #4 | xong | `2f7a90f`; `editor` vướng lỗi hạ tầng có sẵn ở upstream (2593 test qua, 0 sai), có ghi chú trên PR |
| `rk make` chặng 1: yêu cầu clip | xong | `requests.draft.json` từ `plan.json` + bản đọc: file, giây, tỉ lệ khung, khung prompt có TODO (đánh số cảnh khi một clip phủ nhiều cảnh) |
| `rk make` chặng 2: bảng duyệt | xong | Cất clip giữ chỗ, `materials --check`, `inputs show`; trả tổng credits, ảnh đầu vào, `summary.md`; exit 3 chờ người dùng |
| `rk make` chặng 3: sinh và dựng | xong | `--agreed` → `inputs confirm`; `--confirm --max-credits N` → `materials` (hỗ trợ `--no-wait`, exit 4 khi đang sinh); fill, nhạc gốc, `sfx place`, hợp đồng replication, `preflight`, render |
| Hợp đồng replication ở bước dựng | xong | Tự thêm hiệu ứng vào `replication.audio.json`; khi chưa có `replication.plan.json` thì viết nháp từ `replication timeline` (mọi sự kiện, khung đích, đoạn) và dừng |
| Nhận diện clip giữ chỗ bằng sha256 | xong | Ghi dấu vân tay khi `rk animatic` tạo; file khác bytes (clip thật, footage của người dùng) không bị coi là giữ chỗ, kể cả khi mất `placeholders.json` |
| Bộ sinh giả `adapters/gen-fake` | xong | Cho `POPOST_GEN_CMD` trong test; chạy được toàn đường ống không tốn credits |
| Báo giá khớp popost.ai | xong | popost.ai làm tròn **lên từng clip** (16,4 → 17); `rk quote`/`plan`/`analyze` làm giống vậy |

## Đo được

| Phép thử | Kết quả |
| --- | --- |
| Đường ống đầy đủ trên template demo của popost, bộ sinh giả | plan → animatic → make (yêu cầu → bảng duyệt → đồng ý → sinh → render): qua, clip thật thay đúng chỗ clip giữ chỗ |
| Chặng 2 trên kế hoạch muse_1, **báo giá thật của popost.ai** | 3 clip, 19 s, Seedance 2 Mini 480p: 17 + 37 + 25 = **79 credits**; chưa sinh, chưa tốn phí (số dư 0) |
| Ước tính trước đây so với giá thật | 77,9 (cộng thẳng) → nay 79 (làm tròn từng clip), khớp đúng |

Các số 77,9 trong báo cáo Sprint 2–4 là cách tính cũ; giá thật là 79.

## Chưa kiểm được

- Chặng 3 với popost.ai thật (sinh clip tốn credits): tài khoản có số dư 0. Đường đi của chặng 3 đã chạy thật với bộ sinh giả;
  khi có credits cần một lần chạy thật có giám sát, rồi so `chargedCredits` với báo giá.
- `rk make` chưa tự viết `method` cho hợp đồng replication: đó là phán đoán của agent; rk chỉ dựng khung và dừng.

## Đường tắt sau Sprint 5

```text
rk analyze video.mp4        # đọc video mẫu, bản nháp elements, ANALYZE.md
rk plan                     # template, fill.draft.json, PLAN.md     (sau khi agent hoàn tất bản đọc)
rk animatic --fill fill.draft.json   # xem nháp
rk make                     # requests.draft.json                     (agent viết prompt → requests.json)
rk make --lang vi           # bảng duyệt một tin, exit 3              (gửi người dùng)
rk make --agreed "<lời họ>" --confirm --max-credits N    # sinh, dựng, render
```

## Kiểm tra

`npm run check:kit`: 11 file test, 64 test đạt; typecheck, eslint sạch.
