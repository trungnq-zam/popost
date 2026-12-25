# Sprint 13 — kết quả (remake hàng loạt, popost 4.6.34)

P3-4: nhiều remake một lúc, một lần duyệt và một trần ngân sách cho cả lô, chạy qua đêm, không trả tiền hai lần.

| Việc | Trạng thái | Ghi chú |
| --- | --- | --- |
| Đồng bộ upstream | xong | popost 4.6.32 → 4.6.34 (15 commit), merge không xung đột; `npm run check`: 305 file, 3095 test đạt; `scripts/sync-upstream.sh` merge khi main của fork đã có commit riêng |
| `rk batch new` | xong | nguồn: radar (video đứng đầu có file trên máy), `top-*.json`, danh sách `.txt`, thư mục, video, hoặc `--format ID --count N` (thư viện định dạng của Sprint 12); mỗi video một thư mục `items/<id>` |
| `rk batch prepare` | xong | mọi bước miễn phí: `rk analyze`, `rk plan` hoặc template của định dạng, bảng duyệt của `rk make`; dừng ở chỗ agent cần viết hoặc ở giá; `summary.md` là MỘT tin duyệt cho cả lô |
| `rk batch run` | xong | ghi lời đồng ý cho đúng những gì đã cho xem; lấy về clip đang sinh trước; chạy theo thứ tự khi phần đã duyệt còn vừa trần; dừng khi chạm trần; xem lại clip đang sinh định kỳ |
| `rk batch status`, `batch.html` | xong | trạng thái, giá, đã tiêu từng video; không cuộn ngang ở 390 px |
| Nghiệm thu: 10 video qua đêm, không vượt trần, không tính tiền trùng | đạt khi diễn tập | popost thật, bộ sinh giả có giá (không ai bị trừ tiền); chạy có phí cần credits |

## Cách lô giữ tiền

- **Một lần duyệt**: `prepare` dựng bảng duyệt của popost (`video inputs show`) cho từng video và gom vào `summary.md`: prompt,
  model, giây, credits, ảnh đầu vào, tổng, số dư. `run --agreed "<lời người dùng>"` ghi lời đó cho đúng các video đang chờ,
  kèm dấu vân tay của thứ đã cho xem (bảng duyệt và `requests.json`). Video bị sửa sau khi duyệt không chạy ("đổi sau khi duyệt").
- **Trần**: `--budget N` cho cả lô, và số dư popost.ai khi clip do popost.ai sinh. Video chạy theo thứ tự đã duyệt; video
  đầu tiên không vừa phần còn lại thì lô dừng, các video sau chờ trần mới. Mỗi video sinh với `--max-credits` bằng đúng
  phần đã duyệt: giá tăng sau khi duyệt thì popost từ chối, không trừ tiền.
- **Không trả hai lần**: clip đang sinh (đã trả khi gửi) được lấy về trước khi gửi bất cứ gì mới; popost không gửi lại
  clip đã có hay đang sinh. `batch.json` ghi trước và sau mỗi bước.
- **Bị ngắt**: video đang chạy lúc bị ngắt được tính đủ phần đã duyệt (popost chưa kịp báo số đã tiêu), rồi đi tiếp với
  cùng lời đồng ý nếu đầu vào chưa đổi. Trần vì vậy luôn giữ, có khi tính dư; số thật xem ở popost.ai.
- **Một lệnh một lúc**: `batch.lock` giữ pid của lệnh đang chạy; lệnh thứ hai bị từ chối; khoá của tiến trình đã chết được
  lấy lại.
- **Generator riêng** (`POPOST_GEN_CMD`): popost chỉ báo giá clip của nó sau khi đầu vào được xác nhận, nên `summary.md`
  ghi "chưa có giá" và lô cần `--per-video N` (mức tối đa mỗi video người dùng đồng ý); popost giữ từng video trong mức đó.

## Diễn tập 10 video (popost thật, bộ sinh giả 1,5 credits/giây, không ai bị trừ tiền)

Định dạng: template demo của popost (4 cảnh, 1 clip 4 giây, 3 đồ hoạ), 10 remake, mỗi video 6 credits. Phần agent viết
(dòng chữ, scene, prompt) do một script đứng thay.

| Bước | Thời gian | Kết quả |
| --- | --- | --- |
| `new`, 3 lần `prepare` (xen phần agent viết) | 18 giây | 10 video chờ duyệt, `summary.md` |
| `run --agreed ... --per-video 6`, rồi `run --confirm --budget 45` | dừng ở giây 33 (kill) | 3 đã render, video 04 đã có clip nhưng chưa render; rk tính 24 credits |
| chạy lại `--budget 45` | 37 giây | lấy khoá của tiến trình đã chết, render 04 bằng clip đã có, chạy 05–07; 42/45; 08–10 vượt trần |
| chạy lại `--budget 60` | 28 giây | 10/10 đã render, 60/60 |

Sổ của bộ sinh giả (`RK_FAKE_LEDGER`): 10 clip, 10 file khác nhau, 60 credits, khớp số rk tính. Lần diễn tập đầu để lộ
hai lỗi đã sửa: hai lệnh `run` chạy cùng lúc trên một lô (nay có khoá), và video bị ngắt trước khi popost ghi lời đồng ý
không chạy tiếp được (nay chạy tiếp với cùng lời đồng ý).

## Thay đổi khác

- `rk make`: chế độ chỉ báo giá cho lô (dừng ở bảng duyệt, hoặc "sẵn sàng" khi không còn clip nào phải sinh, không dựng);
  `chargedCredits` có trong mọi kết quả sau khi clip đã gửi, kể cả khi bước sau dừng.
- `rk radar top`: video đo đúng thời điểm "bây giờ" không còn rơi khỏi khoảng 7 ngày.
- `adapters/gen-fake`: `RK_FAKE_CREDITS` (giá giả mỗi giây clip) và `RK_FAKE_LEDGER` (sổ ghi clip đã sinh) để diễn tập ngân sách.

## Còn thiếu

- Chạy có phí thật: cần credits trên popost.ai (số dư hiện là 0). Lô sẽ báo thiếu trong `summary.md` và dừng khi hết.
- Nguồn My Inspirations: popost chưa có endpoint công khai để liệt kê; lô lấy từ radar, danh sách hoặc thư mục.
- Video mẫu từ link (chưa có file) cần `popost link parse --confirm` (có phí) hoặc tải về trước; lô báo bỏ qua.

## Kiểm tra

`npm run check:kit`: 23 file test, 182 test đạt (`rk batch` 17 test, một test tích hợp với popost thật trên template demo); typecheck, eslint sạch. `npm run check` của cả repo trên popost 4.6.34: 305 file, 3095 test đạt.
