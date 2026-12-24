# Đề xuất gửi upstream: vị trí, căn lề, cỡ chữ và kiểu hiện chữ cho từng dòng (P1-5)

- Trạng thái: bản nháp, chưa gửi PopostAI/popost
- Phạm vi code: `skills/popost/src/video/template/` (`save.ts`, `fill.ts`, `types.ts`, `check-captions.ts`), engine vẽ caption

## Vấn đề (gặp thật khi remake muse_1.mp4)

1. Template chỉ giữ **một** dải caption (`captions.box`, ở đây `[0.08, 0.6287, 0.84, 0.1355]`) cho mọi beat. Video mẫu đặt
   dòng 1 ở y ≈ 0,44 và câu chốt lớn ở y ≈ 0,41–0,60 (cỡ chữ gấp đôi), các dòng còn lại ở y ≈ 0,66–0,77. Bản remake buộc
   phải dồn tất cả vào một dải, hoặc vẽ câu chốt trong scene (trái quy tắc "scene không vẽ caption").
2. `style.align` đo ra `center` trong khi video mẫu căn trái; fill không có cách ghi đè căn lề.
3. Kiểu hiện chữ của video mẫu (chùm tia trắng bung ra, chữ lật về đúng chiều trong khoảng 0,25 s) không có sẵn; phải tự
   vẽ trong overlay và tự canh giờ theo beat (`burstAt`), dễ lệch khi fill đổi nhịp.

## Đề xuất

- `template save`: giữ thêm hộp và cỡ chữ **của từng beat** từ OCR (`text.json` đã có hộp từng dòng) thành
  `captions.beats[i].box` / `.size`, bên cạnh dải chung (dải chung vẫn là mặc định, tương thích ngược).
- Fill: cho phép phần tử của `captions` là object:
  `{ "text": "...", "box": [x, y, w, h]?, "align": "left|center|right"?, "size": số?, "reveal": "whole|words|chars|burst|pop|type"? }`;
  chuỗi thuần giữ nguyên nghĩa cũ. Thêm `captionAlign` cấp fill.
- Engine: các kiểu hiện chữ `burst` / `pop` / `type` vẽ cùng caption, tự khai báo cue âm thanh (`sparkle`, `pop`,
  `typing`) để `sfx place` đặt tiếng mà không cần scene.
- `check`: cảnh báo khi hộp beat của fill lệch quá 10% chiều cao so với beat tương ứng của video mẫu, như cách đang so cỡ chữ.

## Nghiệm thu

Remake muse_1.mp4 có dòng 1 ở đúng vị trí, câu chốt lớn ở giữa khung, chữ căn trái và hiện kiểu tia sáng, **không**
cần overlay tự vẽ; `compare` không còn chênh vị trí caption ở các beat đó.
