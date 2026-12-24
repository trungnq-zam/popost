# remake-kit (`rk`)

Bộ công cụ remake video quanh popost: tìm, phân tích, chuyển thể, sản xuất, đăng, đo. `rk` gọi `popost` như một tiến
trình con và chỉ đọc/ghi JSON công khai của nó; lõi `skills/popost` không bị sửa, nên cập nhật upstream luôn merge sạch.
Kế hoạch: tài liệu "Popost Remake Toolkit — Spec & Roadmap thực hiện"; các quyết định trong `docs/remake-kit/`.

## Cài và chạy (từ gốc repo)

```bash
npm ci
npm run build:skill          # popost CLI từ source
npm run build:kit            # rk (dist/rk.js) + trình đọc chữ Vision (macOS)
npx rk doctor                # máy này làm được gì, còn thiếu gì, lệnh để sửa
eval "$(npx rk env)"         # đặt POPOST_OCR_CMD tới adapter đã build
```

Biến môi trường:

| Biến | Ý nghĩa |
| --- | --- |
| `RK_POPOST` | lệnh popost (mặc định `popost`; ví dụ `node skills/popost/dist/cli.js`) |
| `RK_PROFILE` | profile popost truyền vào (`popost --profile <tên>`), ví dụ `claude-code` |
| `RK_SAMPLE_VIDEO` | đường dẫn tới video thử chuẩn (muse_1.mp4) để chạy test tích hợp; video không được commit |

## Lệnh (Sprint 1)

| Lệnh | Làm gì |
| --- | --- |
| `rk doctor [--json]` | kiểm tra cục bộ Node, popost, ffmpeg, Chrome, tài khoản và 5 năng lực (đọc chữ, nghe lời thoại, giọng đọc, sinh clip/ảnh, nhạc), mỗi năng lực có nhà cung cấp và lệnh sửa; không gửi gì, không tốn phí |
| `rk env` | in `export POPOST_OCR_CMD=...` cho adapter đã build |

## Adapter

- `adapters/ocr-vision`: trình đọc chữ cho `POPOST_OCR_CMD` dùng Apple Vision (macOS), ưu tiên tiếng Việt rồi tiếng Anh.
  Build: `npm run build:ocr -w remake-kit` (binary ở `adapters/ocr-vision/bin/`, không commit). Hợp đồng vào/ra:
  `skills/popost/references/own-services.md`, mục "On-screen text".

## Kiểm tra

```bash
npm run check:kit                                   # typecheck + eslint (cấu hình riêng) + vitest
RK_SAMPLE_VIDEO=/path/to/muse_1.mp4 npm run check:kit   # thêm test đọc đủ 11 dòng chữ của video thử chuẩn
```

Test cần popost hoặc macOS tự bỏ qua khi không có. CI: `.github/workflows/remake-kit.yml` (Ubuntu và macOS).

## Quy ước

- Không sửa `skills/popost/`; việc cần sửa lõi viết thành đề xuất PR gửi upstream (`docs/remake-kit/proposals/`).
- Đồng bộ upstream: `scripts/sync-upstream.sh`.
- Không commit nhị phân, khoá API hay video; giữ mọi bước có phí qua báo giá và `--max-credits` của popost.
