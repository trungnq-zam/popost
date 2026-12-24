# Đề xuất gửi upstream: bước kéo thả cho `popost video capture` (P1-6)

- Trạng thái: bản nháp, chưa gửi PopostAI/popost
- Phạm vi code: `skills/popost/src/video/capture/steps.ts` (`KEYS`, kiểm tra plan, `stepFrames`), `director.ts`

## Vấn đề

Plan quay màn hình có `hold`, `scroll`, `zoom`, `highlight`, `clear`, `point`, `hover`, `click`, `type`, `pointer`,
`wait` nhưng không có kéo thả. Cảnh quay màn hình của muse_1.mp4 (giây 2,9–6,1) là thao tác kéo một khối sang hàng khác;
bản remake phải thay bằng "bấm chọn rồi bấm thả", sai cơ chế so với video mẫu.

## Đề xuất

Bước mới:

```json
{ "drag": { "from": "#chip1", "to": "#composer", "frames": 30, "ease": "in-out", "hold": 6 } }
```

- Con trỏ đi tới `from` (như `click`), nhấn giữ, di chuyển theo `ease` trong `frames` khung tới giữa `to`, giữ `hold`
  khung, thả. Con trỏ và vòng nhấn vẽ vào bản ghi như các bước hiện có.
- Gửi sự kiện thật qua CDP: `Input.dispatchMouseEvent` (pressed/moved/released) mỗi khung; với trang dùng HTML5
  drag-and-drop thì `Input.setInterceptDrags` + `Input.dispatchDragEvent`.
- `from`/`to` nhận selector như các bước khác, hoặc `[x, y]` theo px của trang.
- `stepFrames` cộng phần di chuyển tới `from`, `frames` và `hold`; kiểm tra plan báo lỗi khi thiếu `from`/`to`.

## Nghiệm thu

Trang thử có danh sách kéo thả (pointer events và HTML5 DnD) được quay đúng: phần tử đổi chỗ, con trỏ đi liền mạch;
cảnh 2 của remake muse_1 quay được thao tác kéo thả thật.
