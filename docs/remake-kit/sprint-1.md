# Sprint 1 — kết quả (tuần 1, bắt đầu 2026-12-24)

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Chốt hướng giấy phép (P0-1) | chờ chủ dự án | Bản ghi quyết định: `decisions/0001-license-direction.md`, đề xuất A |
| Remote `upstream`, lên 4.6.32, `npm run check` (P0-1) | xong | Fast-forward, không commit mới; 3046 test đạt; script `scripts/sync-upstream.sh` |
| Khung `packages/remake-kit`, `rk doctor`, `rk env`, vitest, CI (P0-2, P0-8) | xong | Workspace mới, lệnh gốc `build:kit`, `check:kit`; CI `.github/workflows/remake-kit.yml` (Ubuntu, macOS) |
| Trình đọc chữ Vision vào `adapters/ocr-vision` + build (P0-3) | xong | `npm run build:ocr -w remake-kit`; binary không commit |
| Test đọc đủ dòng chữ của muse_1.mp4 (P0-3) | xong | Chạy khi đặt `RK_SAMPLE_VIDEO`; 11/11 dòng (1 dòng lệch 1 ký tự do nền rối, cho phép như popost) |
| Đăng ký app TikTok, nộp audit (P2-1) | việc của chủ dự án | Hướng dẫn: `tiktok-developer-setup.md` |
| Bộ video thử chuẩn và mốc KPI | một phần | Có muse_1.mp4; cần thêm 4 video (người dẫn nói vào camera, sản phẩm, motion design, carousel) |
| Đề xuất PR P1-5, P1-6 | xong (bản nháp) | `proposals/`; chưa gửi upstream |

## Mốc đo ban đầu trên muse_1.mp4 (20,3 giây, 1080×1920), MacBook, popost 4.6.32

| Chỉ số | Giá trị | Cách đo |
| --- | --- | --- |
| Đọc video mẫu (`describe`) có đọc chữ và nghe lời thoại cục bộ, không cache | 27 giây | `time popost video describe`, `POPOST_VIDEO_CACHE=off` |
| `popost video text` riêng phần đọc chữ | khoảng 23 giây | test `sample-captions` |
| Render bản nháp 609 khung | khoảng 29 giây | `render.json` của lần remake thử |
| Số lệnh popost chạy tay từ video mẫu đến bản nháp | khoảng 40 | đếm trong phiên remake thử |
| Thời gian từ video mẫu đến bản nháp có agent dẫn | vài giờ (gồm dựng adapter, đọc tài liệu) | ước lượng từ phiên remake thử, chưa có đồng hồ |

Mốc "số lệnh" và "thời gian có agent dẫn" là chỉ số giai đoạn 1 phải kéo xuống (mục tiêu 3 lệnh, dưới 5 phút).
