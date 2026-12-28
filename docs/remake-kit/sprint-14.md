# Sprint 14 — kết quả (bản địa hoá)

P3-6: một remake ra nhiều ngôn ngữ, dùng lại mọi clip: dịch chữ trên màn hình và phụ đề, lồng tiếng khi có lời dẫn.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Bảng dịch `localize/strings.json` | xong | caption, lời dẫn, thanh mục, chữ trên cảnh, chữ trong scene, tiêu đề/mô tả/hashtag (`post.json`); số ký tự tối đa theo template; một cột TODO mỗi ngôn ngữ cho agent dịch |
| Dựng bản mỗi ngôn ngữ | xong | `localize/<lang>/`: bản chép của project (clip, cảnh quay dùng lại), scene đã dịch, `fill.json`, render `remake.<lang>.mp4` |
| Phụ đề, bài đăng | xong | `rk export` từng nền tảng trong `localize/<lang>/export/`: `captions.srt` và `post.md` bằng ngôn ngữ đó |
| Kiểm chữ gốc còn sót | xong | đọc chữ trên khung bằng đúng ngôn ngữ của bản; bản khác hệ chữ (tiếng Trung so với tiếng Việt) đọc thêm một lần bằng ngôn ngữ gốc |
| Lồng tiếng | xong (bộ đọc giả) | `--speak`, `--voice lang=tên`, giữ nhịp bản gốc; giọng thật cần `POPOST_TTS_CMD` hoặc giọng popost.ai (có giá) |
| Nghiệm thu: video thử ra đủ 3 bản Việt, Anh, Trung | đạt trên bản nháp muse_1 và remake demo | muse_1 bản hoàn chỉnh (có clip thật) chờ credits |

## Cách làm

1. `rk localize <thư mục remake> --lang en,zh`: viết `localize/strings.json`, không dựng gì. Mỗi dòng có chỗ của nó
   (`fill.json captions[2]`, `project/scenes/tail.html`), chữ gốc, số ký tự tối đa (chữ Hán tính riêng) và
   `"en": "TODO tiếng Anh, tối đa 37 ký tự"`. Agent dịch từng cột. Chạy lại với ngôn ngữ mới thì thêm cột, giữ phần đã
   dịch; dòng gốc đổi thì hỏi lại kèm bản dịch cũ.
2. Chạy lại cùng lệnh: mỗi ngôn ngữ dịch xong được dựng, render và xuất bài. Dòng dài hơn chỗ của nó được báo (`dài:`).
3. `localize/index.html` đặt các bản cạnh nhau, kèm bảng mọi dòng chữ theo từng ngôn ngữ.

Những gì không dịch được bằng chữ:

- **Cảnh quay màn hình** (ghi trong `plan.json`) vẫn là giao diện tiếng gốc. rk nhắc tên file; quay lại bằng ngôn ngữ kia rồi
  đặt vào `localize/<lang>/assets/<tên file>`, file đó thay file gốc khi dựng.
- **Clip AI có người nói** giữ lời đã sinh. popost không cho lồng giọng đọc riêng lên clip AI (clip giữ tiếng do model
  sinh), nên muốn đổi lời phải sinh lại clip bằng ngôn ngữ kia (tốn credits).
- **Lồng tiếng** chỉ làm được ở phần không phải clip AI (đồ hoạ, quay màn hình, cảnh quay của người dùng), và chỉ khi video
  mẫu có lời dẫn hoặc người dùng yêu cầu (`--voice-asked "<lời của họ>"`): đó là luật của popost.

## Chạy thật

**muse_1** (bản nháp 0 đồng của Sprint 4: clip giữ chỗ, quay màn hình khung chat, 3 scene, nhạc gốc), trên một bản chép:

| Bước | Kết quả |
| --- | --- |
| Lần đầu | 14 dòng: 6 caption, 8 chữ trong 3 scene (`AI 101`, `DÙNG AI CHO ĐÚNG`, `Hỏi rõ ràng, AI trả lời trúng`) |
| Dịch (agent) rồi chạy lại | bản tiếng Anh và tiếng Trung, mỗi bản khoảng 75 giây gồm render, xuất 3 nền tảng và đọc chữ |
| Khung hình 3 bản | caption và scene đã dịch; chữ Hán hiện đúng bằng font CJK của popost; câu dài tự xuống dòng trong khung |
| Kiểm chữ gốc còn sót | cả hai bản báo chữ tiếng Việt còn trên màn hình: từ clip giữ chỗ của bản nháp và từ đoạn quay khung chat tiếng Việt (đúng: cảnh quay này phải quay lại) |

**Remake demo** (template demo của popost, clip do bộ sinh giả làm): bản Việt, Anh, Trung dài bằng nhau; phụ đề `.srt`
tiếng Trung đúng chữ; `post.md` có tiêu đề đã dịch; trình đọc chữ đọc được chữ Hán (báo dòng lấn vùng giao diện).

**Lồng tiếng** với bộ đọc giả (`adapters/tts-fake`, cảnh quay của người dùng thay clip AI, `--voice-asked`): bản tiếng
Trung có tiếng, dài 7,5 s so với 7,0 s của bản gốc (trong ngưỡng 10% của popost).

## Thay đổi khác

- `rk make`: tách bước dựng (`buildProject`) để dùng lại; thêm cờ cho `template fill`; `template fill` hỏi giá (giọng
  popost.ai) thì trả exit 3.
- `rk export`: `post.json` (tiêu đề, mô tả, hashtag) điền vào `post.md`; nhận project riêng và danh sách chữ gốc cần kiểm.
- `adapters/ocr-vision`: `RK_OCR_LANGS` đổi ngôn ngữ đọc (trước chỉ đọc tiếng Việt và tiếng Anh, nên bỏ sót chữ Hán).
- `adapters/tts-fake`: bộ đọc giả cho test và diễn tập lồng tiếng.

## Còn thiếu

- Giọng thật: chưa có bộ đọc trên máy (Kokoro chỉ có tiếng Anh, tiếng Trung; cài theo `skills/popost/tools/video/tts-sherpa-kokoro`)
  và tài khoản popost.ai có số dư 0. Tiếng Việt cần giọng popost.ai hoặc dịch vụ của bạn.
- `rk make` chưa lồng tiếng cho bản gốc (`--speak`): bản gốc có lời dẫn hiện vẫn im; `rk localize --lang vi,... --speak` dựng
  được bản gốc có giọng.
- Bản muse_1 hoàn chỉnh (clip thật) chờ credits; `rk localize` chạy y hệt trên nó.

## Kiểm tra

`npm run check:kit`: 24 file test, 193 test đạt; typecheck, eslint sạch. `rk localize` có 11 test (hai test tích hợp với
popost thật: 3 ngôn ngữ, và lồng tiếng bằng bộ đọc giả).
