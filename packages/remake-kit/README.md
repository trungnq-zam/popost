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
| `RK_IG_ACCESS_TOKEN`, `RK_IG_USER_ID`, `RK_IG_TOKEN_FILE` | Instagram (Reels) cho `--live`: token và id tài khoản Instagram chuyên nghiệp; tệp mặc định `~/.rk/instagram-token.json` (`{ "access_token", "ig_user_id" }`) |
| `RK_YT_ACCESS_TOKEN`, `RK_YT_REFRESH_TOKEN`, `RK_YT_CLIENT_ID`, `RK_YT_CLIENT_SECRET`, `RK_YT_TOKEN_FILE` | YouTube (Shorts) cho `--live`; tệp mặc định `~/.rk/youtube-token.json`, ghi lại khi làm mới token |
| `RK_C2PATOOL` | lệnh c2patool (mặc định `c2patool`) để gắn Content Credentials khi `rk export` video có clip AI |
| `RK_TIKTOK_ACCESS_TOKEN`, `RK_TIKTOK_REFRESH_TOKEN`, `RK_TIKTOK_CLIENT_KEY`, `RK_TIKTOK_CLIENT_SECRET`, `RK_TIKTOK_TOKEN_FILE` | token TikTok cho `rk publish run --live` và `rk metrics fetch --live` (tệp token mặc định `~/.rk/tiktok-token.json`, quyền 600, ghi lại khi làm mới); không commit, không dán vào chat |
| `RK_SAMPLE_VIDEO` | đường dẫn tới video thử chuẩn (muse_1.mp4) để chạy test tích hợp; video không được commit |

## Lệnh

| Lệnh | Làm gì |
| --- | --- |
| `rk doctor [--json]` | kiểm tra cục bộ Node, popost, ffmpeg, Chrome, c2patool (tuỳ chọn), tài khoản và 5 năng lực (đọc chữ, nghe lời thoại, giọng đọc, sinh clip/ảnh, nhạc), mỗi năng lực có nhà cung cấp và lệnh sửa; không gửi gì, không tốn phí |
| `rk env` | in `export POPOST_OCR_CMD=...` cho adapter đã build |
| `rk setup [--yes]` | chuẩn bị trình đọc chữ Vision và bộ nghe lời thoại cục bộ (`popost video transcriber prepare --light`, khoảng 160 MB); không có `--yes` thì chỉ nói sẽ làm gì |
| `rk quote <template-dir> [--model ID]` | chi phí ở 3 mức (0 đồng / tiết kiệm / cao cấp) từ giá trực tiếp của `popost video generate --models` và số dư tài khoản; không sinh, không tốn phí |
| `rk analyze <video\|link> [--dir DIR] [--max-credits N]` | đọc video mẫu vào thư mục làm việc chỉ bằng phần miễn phí (trình đọc chữ và bộ nghe cục bộ, bỏ phân tích âm thanh trả phí), chạy `replication init`, viết `ref/elements.draft.json` (thời gian, kiểu cắt, màu nền, các dòng chữ chèn lên hình đã lọc khỏi chữ giao diện) và `ANALYZE.md` (tóm tắt, ước tính thô 3 mức, việc tiếp theo). Link mạng xã hội: chỉ báo giá (`link quote`), không tự đọc vì tốn credits |
| `rk todo [work-dir\|ref\|file.json]` | những chỗ còn giữ chỗ: `TODO` trong `elements.json` / `fill.json`, `fill.json` chưa có, scene khởi đầu chưa thiết kế; exit 1 khi còn. Cổng chặn vì `popost video elements check` vẫn cho qua bản nháp chưa sửa |
| `rk plan [work-dir] [--tier free\|budget\|premium]` | khi bản đọc đã xong (không còn TODO, `elements check`, loại lời nói, `replication check` đều qua): `template save`, `fill.draft.json` (nguồn hình từng cảnh: clip gộp theo mức chi phí và bối cảnh, capture cho cảnh màn hình, scene cho đồ hoạ; dòng chữ đánh dấu `TODO n`), scene khởi đầu, `PLAN.md` (bảng cảnh, clip, giới hạn ký tự kèm câu gốc, nhạc, chi phí, việc tiếp theo). `--template DIR` dùng template có sẵn; `--format ID [--lib DIR]` chép template của một định dạng trong thư viện vào thư mục mới (không cần video mẫu, không đọc lại) và ghi định dạng vào `plan.json` (`rk report` hiện nó). Xem ngay: `rk animatic --fill fill.draft.json` |
| `rk make [work-dir] [--lang vi] [--agreed "..."] [--confirm --max-credits N] [--no-wait]` | lệnh thứ ba, chạy lại được, mỗi lần một chặng: (1) chưa có `requests.json` → `requests.draft.json` (file, giây, tỉ lệ khung, khung prompt có TODO lấy từ bản đọc); (2) `requests.json` sạch → cất clip giữ chỗ, `materials --check`, `inputs show` (bảng duyệt một tin: prompt, model, giây, credits, ảnh đầu vào), exit 3 chờ người dùng; (3) `--agreed` ghi nhận đồng ý, `--confirm --max-credits N` sinh clip trong ngân sách, rồi fill, nhạc gốc nếu kế hoạch là vậy, `sfx place`, kiểm hợp đồng replication (tự thêm hiệu ứng vào `replication.audio.json`, viết nháp `replication.plan.draft.json` khi chưa có), `preflight`, render. Clip đã có đủ thì dựng thẳng (miễn phí). Exit: 0 xong, 1 còn việc, 3 chờ đồng ý, 4 clip đang sinh |
| `rk export <video> [--platform tiktok\|reels\|shorts\|all] [--dir WORK] [--cover S] [--safe t,r,b,l] [--no-c2pa]` | kiểm video đã render theo từng nền tảng và xuất thư mục đăng bài (`export/<nền tảng>/`: video, `cover.jpg`, `captions.srt` từ track caption của project, `post.md` có ô tiêu đề/mô tả/hashtag và danh sách kiểm, `checks.json`). Kiểm: độ dài theo giới hạn, khung 9:16 và độ phân giải, chữ lấn vùng giao diện (đọc chữ trên khung hình, so với vùng an toàn ước lượng của nền tảng), nhạc gốc của video mẫu, chữ của video mẫu còn sót, clip AI cần nhãn. Video có clip AI được gắn Content Credentials (C2PA, IPTC `compositeSynthetic`) bằng c2patool trước khi chép cho từng nền tảng (TikTok và Meta đọc C2PA để tự gắn nhãn AI); không có c2patool thì cảnh báo kèm lệnh cài, `--no-c2pa` để bỏ. `post.json` trong thư mục remake (`title`, `description`, `hashtags`) được điền vào `post.md` thay cho TODO. Exit 1 khi có lỗi (vượt độ dài, sai khung) |
| `rk brand init\|apply [work-dir] [--brand FILE]` | `brand.json` (tên, tagline, CTA, logo, màu chữ, font): `init` viết bản mẫu; `apply` điền vào slot `brand`/`tagline`/`cta`/`logo` của mọi scene và overlay có chỗ đó, đặt `captionColor`/`captionOutline`, cài font (`fill.json.bak` giữ bản cũ). Đổi thương hiệu bằng một file, không sửa scene |
| `rk variants [work-dir] [--file variants.json]` | nhiều bản cho A/B test: `[{ "name": "hook-b", "captions": { "1": "..." }, "slots": { "7": { "offer1": "..." } } }]`; mỗi bản là bản sao project (bỏ cache) + fill đổi, `template check` → fill → `sfx place` → `preflight` → render `variants/<tên>/<tên>.mp4`, và `variants/sheet.jpg` so sánh dòng chữ đầu. Dùng lại clip đã có (từ chối khi còn clip giữ chỗ): không tốn credits |
| `rk publish add\|list\|run\|confirm [--dir WORK]` | hàng đợi đăng bài trong `publish/queue.json`: `add <export/nền tảng> [--at ISO] [--mode draft\|direct] [--privacy LEVEL]` (từ chối khi `post.md` còn TODO hoặc `checks.json` có lỗi; có clip AI hay không lấy từ `checks.json`), `run [--live]`. Không có `--live` thì chép video và đúng nội dung sẽ gửi vào `publish/outbox/` (không gửi gì ra ngoài). `--live`: **TikTok** (Content Posting API; mặc định nháp vào hộp thư, đăng thẳng kiểm `--privacy` với lựa chọn của tài khoản), **Reels** (Instagram Platform: container resumable → tải lên → `FINISHED` → `media_publish`; chỉ `--mode direct` vì API không có bản nháp; kiểm hạn mức 50 bài/24 giờ và 300 MB), **Shorts** (YouTube Data API, tải lên resumable, tiếp từ byte còn thiếu khi đứt; nháp = private, đăng thẳng cần `--privacy public\|unlisted\|private`). Không bao giờ đăng hai lần: id của nền tảng (publish_id, container, phiên tải lên) được ghi xuống trước khi tải. Nhãn AI: qua API khi đường đăng có (`is_aigc` khi TikTok đăng thẳng, `is_ai_generated`, `containsSyntheticMedia`); còn lại (nháp TikTok, outbox) là lời nhắc, `confirm <bài> --ai-label` ghi nhận đã bật trong app; `list` và `rk report` nhắc bài còn chờ |
| `rk metrics [list\|ref\|add\|link\|fetch] [--dir WORK]` | số liệu sau khi đăng, lưu trong `metrics/metrics.json` của thư mục làm việc. `list`: bảng các bài đã đăng (số mới nhất, tương tác, chỉ số so với video mẫu, bài nào quá 24 giờ chưa có số mới). `ref --views N --followers N`: số liệu video mẫu. `add <bài> --views N [--likes --comments --shares --followers --avg-watch S --at ISO --posted-at ISO]`: nhập tay (Reels, Shorts, hoặc khi chưa có app TikTok); `1.234.567` đọc là một số. `link <bài> <link TikTok>`: id bài đăng (bản nháp hoàn tất trong app). `fetch [--live]`: TikTok Display API (`video.list`, `user.info.stats`; tối đa 20 id mỗi lần, tự gắn id cho bản nháp đã đăng), Reels do rk đăng (insights: lượt xem, thích, bình luận, chia sẻ, lưu; `followers_count`), Shorts (`videos.list` theo nhóm 50, `channels.list` số người đăng ký); nền tảng thiếu token thì bỏ qua kèm ghi chú; không có `--live` thì chỉ in các yêu cầu sẽ gửi. Thời gian xem trung bình: nhập tay (TikTok không trả, Meta không ghi đơn vị) |
| `rk report [work-dir] [--post BÀI]` | `report/index.html` (các bài xếp theo chỉ số so với video mẫu, để so biến thể), `report/<bài>.html` (số mới nhất, biểu đồ lượt xem theo ngày với mức của video mẫu, so sánh với video mẫu, cấu trúc: kiểu mở đầu đoán theo chữ, số cảnh, độ dài, biến thể, mức chi phí; bảng các lần đọc số) và `report/report.json`. Trang tự chứa (không tải gì từ ngoài), sáng/tối theo hệ thống. Chỉ số so với mẫu = (lượt xem ÷ follower) của bài ÷ (lượt xem ÷ follower) của video mẫu |
| `rk card <video\|postbundle\|work-dir> [--dir DIR]` | thẻ phân tích nhanh từ bản đọc miễn phí trên máy (`rk analyze` không có `--max-credits`): kiểu mở đầu (dòng chữ đầu và lúc nó hiện), số cảnh, nhịp (giây/cảnh, lần cắt/10 s, chuyển cảnh), chữ trên hình (số dòng, độ dài, vị trí, cỡ), lời nói, độ khó (cảnh cần clip, người nói trước ống kính, lời dẫn) và chi phí remake 3 mức; `card.json` + `card.html` (khung hình lúc dòng chữ mở đầu hiện). Đầu vào: file video, PostBundle của `popost link parse` (kèm tiêu đề, tác giả, số liệu), hoặc thư mục đã đọc (dùng lại, không đọc lại). Thư mục thẻ là thư mục remake: `rk plan` đi tiếp từ đó. muse_1 (20,3 s): 22 giây, 0 credits |
| `rk radar add\|top\|cards [--dir RADAR]` | radar xu hướng trong `radar/radar.json`: `add <file.csv\|links.txt\|postbundle\|thư mục>... [--niche N] [--followers N] [--at ISO]` (CSV một dòng mỗi video và lần đo; tên cột linh hoạt, cả tiếng Việt: `url`/`liên kết`, `niche`/`ngách`, `views`/`lượt xem`, `followers`, `likes`, `comments`, `shares`, `title`, `author`, `published_at`, `measured_at`; số kiểu `1,2M`, `120K`, `1.234.567`); `top [--niche N] [--week 2026-W52 \| --days 7] [--limit 20]`: mỗi ngách xếp theo điểm = lượt xem ÷ follower (video không có follower xếp sau, theo lượt xem), tăng/ngày khi có hai lần đo, ghi `top-<tuần>.html` và `.json`; `cards [--limit 5]`: thẻ cho các video đứng đầu có file video trên máy (từ PostBundle), 0 credits. My Inspirations của popost.ai chưa có endpoint công khai để liệt kê, nên nguồn là CSV, danh sách link và PostBundle |
| `rk format add\|list\|match\|name\|remove [--lib DIR]` | thư viện định dạng (mặc định `~/.rk/formats`, `RK_FORMATS`): một định dạng gom các template có cùng chữ ký cấu trúc: số cảnh (không tính cảnh chớp dưới 0,3 s), số dòng chữ, bố cục khung (toàn khung / khung trong / đồ hoạ) và kiểu hiện chữ (từng từ, gõ chữ, mờ dần, trượt/bật, hiện ngay, hiệu ứng riêng). `add <thư mục remake\|thư mục template> [--name N] [--reference FILE\|URL] [--remake FILE]`: chép template, video mẫu, remake mẫu (`remake.mp4` của `rk make`) và ảnh bìa; thêm lại cùng template thì cập nhật. `list`: các định dạng, `index.html` (video mẫu và remake mẫu cạnh nhau), tiến độ so với mục tiêu 20 định dạng. `match <video\|postbundle\|thư mục>`: so một video mới với thư viện từ bản đọc miễn phí (0 credits), mức giống (khớp từ 85%, gần giống từ 70%) và điểm khác, rồi gợi ý `rk plan <thư mục mới> --format <id>`. `name <id> <tên>`, `remove <mẫu>` |
| `rk batch new\|prepare\|status\|run <thư mục lô>` | remake hàng loạt, một lần duyệt và một trần ngân sách cho cả lô. `new <lô> [<radar\|top-*.json\|danh sách.txt\|thư mục\|video>...] [--format ID --count N] [--limit N] [--niche N] [--tier T]`: mỗi video mẫu (video đứng đầu radar có file trên máy, file trong thư mục hay danh sách) hoặc mỗi remake của một định dạng thành một thư mục `items/<id>`; link chưa có video thì báo bỏ qua. `prepare [--lang vi]`: chạy mọi bước miễn phí (`rk analyze`, `rk plan` hoặc template của định dạng, bảng duyệt của `rk make`), dừng mỗi video ở chỗ agent cần viết (bản đọc, `fill.json`, prompt) hoặc ở giá; `summary.md` là MỘT tin cho người dùng: từng video, prompt, credits, ảnh đầu vào, tổng và số dư. `run --agreed "<lời>" [--per-video N]`: ghi lời đồng ý cho đúng những gì đã cho xem; `--confirm --budget N [--every 120] [--hours 10]`: lấy về clip đang sinh của lần trước trước khi gửi gì mới, rồi chạy từng video theo thứ tự khi phần đã duyệt còn vừa trần (cả số dư popost.ai khi clip do popost.ai sinh), dừng khi chạm trần, xem lại clip đang sinh mỗi `--every` giây trong `--hours` giờ. `batch.json` ghi trước và sau mỗi bước: chạy lại là đi tiếp, không trả tiền hai lần; một lần chạy bị ngắt khi đang sinh thì video đó được tính đủ phần đã duyệt. Video đổi đầu vào sau khi duyệt không chạy. `--per-video`: mức tối đa mỗi video cho clip của generator riêng (popost chỉ báo giá chúng sau khi đầu vào được xác nhận). `status`, `batch.html`: trạng thái, giá, đã tiêu từng video. Exit của `run`: 0 xong, 1 có video dừng hoặc vượt trần, 3 chờ duyệt, 4 còn clip đang sinh |
| `rk localize [work-dir] --lang en,zh [--from vi] [--speak [--voice en=TÊN,zh=TÊN] [--voice-asked "..."]] [--confirm --max-credits N] [--no-export]` | một remake đã xong ra nhiều ngôn ngữ, dùng lại mọi clip và cảnh quay (không tốn credits cho hình). Lần đầu: mọi dòng chữ vào `localize/strings.json`: caption, lời dẫn, thanh mục, chữ trên cảnh (`fill.json`), chữ trong scene (`project/scenes/*.html`, ngoài script, style, head), tiêu đề, mô tả, hashtag (`post.json`); mỗi dòng có chỗ của nó, số ký tự tối đa (theo template, chữ Hán tính riêng) và một cột TODO cho mỗi ngôn ngữ để agent dịch; chạy lại với ngôn ngữ mới thì thêm cột, dòng gốc đổi thì hỏi lại. Cột dịch xong: dựng `localize/<lang>/` (bản chép của project, scene đã dịch, `fill.json`), render `remake.<lang>.mp4`, `rk export` từng nền tảng (phụ đề `.srt` và `post.md` bằng ngôn ngữ đó), đọc chữ trên khung bằng đúng ngôn ngữ đó và báo chữ của bản gốc còn sót (bản khác hệ chữ được đọc thêm một lần bằng ngôn ngữ gốc). Cảnh quay màn hình (theo `plan.json`) vẫn là giao diện gốc: quay lại rồi đặt vào `localize/<lang>/assets/<tên file>`. Lồng tiếng: `--speak` (tự bật khi `fill.json` có lời dẫn), giọng theo `--voice`, giữ nhịp bản gốc (`--keep-length`); popost chỉ lồng tiếng phần không phải clip AI (clip AI giữ tiếng do model sinh, đổi lời phải sinh lại clip) và khi video mẫu có lời dẫn hoặc người dùng yêu cầu (`--voice-asked`); giọng popost.ai có giá: exit 3 tới khi `--confirm --max-credits N`. `localize/index.html`: các bản cạnh nhau và bảng các dòng chữ |
| `rk animatic [work-dir] [--fill FILE]` | bản nháp trước khi có clip thật: clip giữ chỗ có ghi chú cho mọi footage fill.json nhắc tới mà project chưa có, rồi `template fill` và `render`; ghi lại các clip giữ chỗ trong `project/.rk/placeholders.json` |

Mọi lệnh có `--json` để agent đọc. `rk quote` đọc lớp nội dung của bản đọc video mẫu (`elements.json` lưu trong template):
`footage`/`person`/`product` cần clip, `screen` quay giao diện (miễn phí), còn lại là đồ hoạ.

## Đọc số hằng ngày

Số liệu cần cập nhật trong vòng 24 giờ (bài quá hạn hiện `CẦN ĐỌC SỐ` trong `rk metrics`). Với TikTok đã có app và token,
cho máy tự đọc mỗi ngày bằng cron rồi viết lại báo cáo:

```cron
0 9 * * *  cd /đường/dẫn/thư-mục-làm-việc && rk metrics fetch --live && rk report .
```

Token lấy từ biến môi trường hoặc tệp token trong `~/.rk` (quyền 600); cron không đọc biến môi trường của shell, nên dùng
tệp token. Reels do rk đăng và Shorts cũng đọc được qua API; bài đăng tay: `rk metrics add <bài> --views N ...`.
Cách tạo app và lấy token: `docs/remake-kit/tiktok-developer-setup.md`, `docs/remake-kit/instagram-youtube-setup.md`.

## Adapter

- `adapters/ocr-vision`: trình đọc chữ cho `POPOST_OCR_CMD` dùng Apple Vision (macOS), ưu tiên tiếng Việt rồi tiếng Anh; `RK_OCR_LANGS` (mã Vision, ví dụ `zh-Hans,en-US`) đổi ngôn ngữ đọc, `rk localize` tự đặt cho từng bản.
  Build: `npm run build:ocr -w remake-kit` (binary ở `adapters/ocr-vision/bin/`, không commit). Hợp đồng vào/ra:
  `skills/popost/references/own-services.md`, mục "On-screen text".

- `adapters/gen-fake`: bộ sinh clip giả cho `POPOST_GEN_CMD` (màu đơn sắc bằng ffmpeg), chỉ để test và chạy thử đường ống; không bao giờ gọi model. Mặc định 0 credits; `RK_FAKE_CREDITS` (credits mỗi giây clip) cho nó báo giá để diễn tập ngân sách (không ai bị trừ tiền), `RK_FAKE_LEDGER=<file>` ghi mỗi clip đã sinh một dòng để kiểm không clip nào sinh hai lần.
- `adapters/tts-fake`: bộ đọc giả cho `POPOST_TTS_CMD` (một âm nhỏ dài theo số chữ, kèm `<out.wav>.words.json` chia đều cho từng từ), chỉ để test và diễn tập lồng tiếng; không gọi dịch vụ giọng nào.

## Kiểm tra

```bash
npm run check:kit                                   # typecheck + eslint (cấu hình riêng) + vitest
RK_SAMPLE_VIDEO=/path/to/muse_1.mp4 npm run check:kit   # thêm test đọc đủ 11 dòng chữ của video thử chuẩn
```

Test cần popost hoặc macOS tự bỏ qua khi không có. CI: `.github/workflows/remake-kit.yml` (Ubuntu và macOS).

## Quy ước

- Không sửa `skills/popost/`; việc cần sửa lõi viết thành đề xuất PR gửi upstream (`docs/remake-kit/proposals/`).
- Đồng bộ upstream: `scripts/sync-upstream.sh` (fast-forward khi nhánh chưa có gì riêng, merge `upstream/main` khi đã có; dừng nếu xung đột, nghĩa là lõi popost đã bị sửa ở fork).
- Không commit nhị phân, khoá API hay video; giữ mọi bước có phí qua báo giá và `--max-credits` của popost.
