/** `rk <command>`: the remake toolkit around popost: discover, analyze, adapt, produce, publish, measure. */
import { resolve } from 'node:path';
import { ocrAdapter } from './adapters';
import { analyze } from './analyze';
import { plan, type Tier } from './plan';
import { todoReport } from './todo';
import { animatic } from './animatic';
import { make } from './make';
import { brandApply, brandInit } from './brand';
import { variants } from './variants';
import { addToQueue, aiPending, confirmAiLabel, connectorChooser, metaClient, readQueue, runQueue, tiktokClient, youtubeClient } from './publish';
import { addManual, fetchMetrics, linkPost, metricsRows, readMetrics, setReference, type Clients } from './metrics';
import { fmtIndex, fmtNum, fmtPct, writeReport } from './report';
import { exportVideo, PRESETS, type Preset } from './export';
import { doctor, formatDoctor } from './doctor';
import { runPopost, type Runner } from './popost';
import { formatQuote, quoteWith } from './quote';
import { formatSetup, setup } from './setup';
import { readTemplate } from './template';
import { VERSION } from './version';
import { detectC2pa } from './c2pa';
import { makeCard, speechText } from './card';
import { addSources, fmtScore, radarCards, readRadar, top, weekOf, writeTop } from './radar';
import { langName, localize } from './localize';
import { newBatch, prepare, priceText, readBatch, runBatch, STAGE_TEXT, spentOf, stateText, writePage } from './batch';
import { addFormat, formatsOf, GOAL, libraryDir, matchFormats, nameFormat, needsText, readLibrary, removeSample, signatureOfInput, templateForPlan, writeLibraryPage, type Signature } from './format';

export interface Io {
  readonly out: (s: string) => void;
  readonly err: (s: string) => void;
  readonly env: NodeJS.ProcessEnv;
  readonly run: Runner;
  readonly nodeVersion: string;
}

const USAGE = `rk ${VERSION}: bộ công cụ remake video quanh popost

usage: rk <command> [options]

  doctor [--json]                 máy này làm được gì cho một remake, còn thiếu gì, lệnh để sửa (cục bộ, không tốn phí)
  env                             in các dòng export cho adapter đã build (dùng: eval "$(rk env)")
  setup [--yes] [--json]          chuẩn bị trình đọc chữ và bộ nghe lời thoại cục bộ; không có --yes thì chỉ nói sẽ làm gì
  quote <template-dir> [--model ID] [--json]
                                  chi phí remake ở 3 mức (0 đồng / tiết kiệm / cao cấp) theo giá model hiện tại; không tốn phí
  analyze <video|link> [--dir DIR] [--max-credits N] [--json]
                                  đọc video mẫu (chỉ phần miễn phí nếu không có --max-credits), viết bản nháp elements và ANALYZE.md
  todo [work-dir|ref-dir|file.json] [--json]
                                  chỗ còn giữ chỗ: TODO trong elements.json / fill.json, scene khởi đầu chưa thiết kế (exit 1 khi còn)
  plan [work-dir] [--tier free|budget|premium] [--name N] [--template DIR | --format ID [--lib DIR]] [--model ID] [--json]
                                  từ bản đọc đã hoàn tất: template save, fill.draft.json, scene khởi đầu, PLAN.md (không tốn phí);
                                  --format: template của một định dạng trong thư viện, không cần video mẫu
  animatic [work-dir] [--template DIR] [--fill FILE] [--project DIR] [--out FILE] [--json]
                                  bản nháp trước khi có clip thật: clip giữ chỗ cho mọi footage còn thiếu, fill, render
  make [work-dir] [--lang vi] [--agreed "<lời người dùng>"] [--confirm --max-credits N] [--no-wait] [--out FILE] [--json]
                                  từ kế hoạch xong tới video: requests.draft.json → bảng duyệt (exit 3, chờ người dùng đồng ý)
                                  → sinh clip trong ngân sách đã đồng ý → fill, nhạc, hiệu ứng, preflight, render
  export <video> [--platform tiktok|reels|shorts|all] [--dir WORK] [--out DIR] [--cover S] [--safe t,r,b,l] [--no-c2pa] [--json]
                                  kiểm video theo từng nền tảng (độ dài, khung, chữ lấn vùng giao diện, nhạc gốc, chữ cũ, nhãn AI)
                                  và xuất thư mục đăng bài: video, cover.jpg, captions.srt, post.md, checks.json; video có clip AI
                                  được gắn Content Credentials (C2PA, cần c2patool)
  brand init|apply [work-dir] [--brand FILE] [--json]
                                  brand.json (tên, tagline, CTA, logo, màu chữ, font) → điền vào các slot brand/tagline/cta/logo của scene và overlay
  variants [work-dir] [--file variants.json] [--json]
                                  nhiều bản (câu mở đầu, câu chốt, slot khác) dùng lại clip đã có: không tốn credits; mỗi bản một MP4 và ảnh so sánh
  publish add <export-folder> [--dir WORK] [--at ISO] [--mode draft|direct] [--privacy LEVEL]
  publish list [--dir WORK]
  publish run [--dir WORK] [--live]
  publish confirm <bài> --ai-label [--dir WORK]
                                  hàng đợi đăng bài; không có --live thì không gửi gì ra ngoài (chép vào publish/outbox).
                                  TikTok: nháp vào hộp thư mặc định, đăng thẳng cần --privacy. Reels: --mode direct đăng công khai
                                  (API không có bản nháp). Shorts: nháp = tải lên private, đăng thẳng cần --privacy public|unlisted|private.
                                  Nhãn AI đi qua API khi có; còn lại là lời nhắc, xác nhận bằng confirm --ai-label
  metrics [list] [--dir WORK]     bảng số liệu các bài đã đăng: số mới nhất, tương tác, chỉ số so với video mẫu, bài nào cần đọc số
  metrics ref --views N --followers N [--likes N --comments N --shares N] [--url URL] [--dir WORK]
                                  số liệu video mẫu (lượt xem và follower của tài khoản đăng nó)
  metrics add <bài> --views N [--likes N --comments N --shares N --followers N --avg-watch S --at ISO --posted-at ISO] [--dir WORK]
                                  một lần đọc số nhập tay (Reels, Shorts, hoặc TikTok khi chưa có app)
  metrics link <bài> <id|link TikTok> [--dir WORK]
                                  id trên nền tảng của một bài (bản nháp TikTok hoàn tất trong app, bài đăng tay)
  metrics fetch [--dir WORK] [--live]
                                  đọc số qua API: TikTok (Display API), Reels (insights), Shorts (videos.list); lượt xem, thích,
                                  bình luận, chia sẻ, follower; không có --live thì chỉ in những gì sẽ hỏi, không gửi gì ra ngoài
  report [work-dir] [--post BÀI] [--json]
                                  report/index.html (các bài cạnh nhau), report/<bài>.html (số liệu, biểu đồ lượt xem, so với
                                  video mẫu, cấu trúc: kiểu mở đầu, số cảnh, biến thể) và report/report.json
  card <video|postbundle|work-dir> [--dir DIR] [--json]
                                  thẻ phân tích nhanh từ bản đọc miễn phí trên máy: kiểu mở đầu, số cảnh, nhịp, chữ trên hình,
                                  lời nói, độ khó, chi phí 3 mức; card.json + card.html (0 credits)
  radar add <file.csv|links.txt|postbundle|folder>... [--niche N] [--followers N] [--at ISO] [--dir RADAR]
  radar top [--niche N] [--week 2026-W52 | --days 7] [--limit 20] [--dir RADAR] [--json]
  radar cards [--niche N] [--week ...] [--limit 5] [--dir RADAR]
                                  radar xu hướng: điểm = lượt xem ÷ follower, tăng/ngày khi có hai lần đo; top theo ngách mỗi
                                  tuần (top-<tuần>.html/.json); thẻ cho các video đứng đầu có file video trên máy
  format add <work-dir|template-dir> [--name N] [--reference FILE|URL] [--remake FILE] [--lib DIR]
  format list [--lib DIR] [--json]
  format match <video|postbundle|work-dir|template-dir> [--limit 3] [--dir DIR] [--lib DIR] [--json]
  format name <id> <tên> [--lib DIR]
  format remove <mẫu> [--lib DIR]
                                  thư viện định dạng: gom template theo số cảnh, số dòng chữ, bố cục khung, kiểu hiện chữ; mỗi mẫu
                                  giữ video mẫu và remake mẫu; match so một video mới với thư viện (đọc trên máy, 0 credits);
                                  thư viện mặc định ~/.rk/formats (RK_FORMATS), trang index.html
  batch new <thư mục lô> [<radar|top-*.json|danh sách.txt|thư mục|video>...] [--format ID --count N [--lib DIR]]
            [--limit 10] [--niche N] [--tier free|budget|premium]
  batch prepare <thư mục lô> [--lang vi]
  batch status <thư mục lô> [--json]
  batch run <thư mục lô> [--agreed "<lời người dùng>" [--per-video N]] [--confirm --budget N] [--every 120] [--hours 10] [--lang vi]
                                  remake hàng loạt: mỗi video một thư mục items/<id>. prepare chạy mọi bước miễn phí, dừng ở chỗ agent
                                  cần viết (bản đọc, fill.json, prompt) hoặc ở giá, và viết summary.md: MỘT tin duyệt cho cả lô.
                                  run (có --confirm) lấy về clip đang sinh của lần trước, rồi chạy từng video khi phần đã duyệt còn
                                  vừa trần (--budget, và số dư), xem lại clip đang sinh mỗi --every giây trong --hours giờ; --per-video:
                                  mức tối đa mỗi video cho clip popost chưa biết giá (generator riêng); batch.json
                                  ghi từng bước nên chạy lại là đi tiếp, không trả tiền hai lần; batch.html là trang theo dõi
  localize [work-dir] --lang en,zh [--from vi] [--speak [--voice en=TÊN,zh=TÊN] [--voice-asked "<lời người dùng>"]]
           [--confirm --max-credits N] [--no-export] [--json]
                                  một remake đã xong ra nhiều ngôn ngữ, dùng lại mọi clip: mọi dòng chữ (caption, lời dẫn, thanh mục,
                                  chữ trên cảnh, chữ trong scene, tiêu đề và hashtag của post.json) vào localize/strings.json, mỗi
                                  ngôn ngữ một cột TODO cho agent dịch, kèm số ký tự tối đa; cột dịch xong thì dựng localize/<lang>/:
                                  fill, scene đã dịch, lồng tiếng khi remake có giọng đọc, render remake.<lang>.mp4, rk export từng
                                  nền tảng (phụ đề, post.md bằng ngôn ngữ đó, kiểm chữ gốc còn sót); localize/index.html đặt các bản cạnh nhau
  --version                       phiên bản rk

Biến môi trường: RK_POPOST (lệnh popost, mặc định "popost"), RK_PROFILE (profile popost, ví dụ claude-code).
`;

/** Flags that take no value. */
const BOOLEAN_FLAGS = ['--json', '--yes', '--confirm', '--no-wait', '--live', '--no-c2pa', '--ai-label', '--speak', '--no-export'];

/** --name value pairs and bare words of argv. */
export const parseArgs = (argv: readonly string[]): { words: string[]; flags: Record<string, string | true> } => {
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--') && !BOOLEAN_FLAGS.includes(a)) {
        flags[a.slice(2)] = next;
        i++;
      } else flags[a.slice(2)] = true;
    } else words.push(a);
  }
  return { words, flags };
};

const opt = (v: string | true | undefined): string | undefined => (typeof v === 'string' ? v : undefined);
/** a decimal as Vietnamese readers write it */
const vi = (n: number): string => String(n).replace('.', ',');

export const main = async (argv: readonly string[], io: Io): Promise<number> => {
  const [cmd, ...rest] = argv;
  const { words, flags } = parseArgs(rest);
  const json = flags.json === true;
  const print = (value: unknown, text: string) => io.out(json ? `${JSON.stringify(value, null, 2)}\n` : text);

  if (!cmd || cmd === 'help' || cmd === '-h' || cmd === '--help') {
    io.out(USAGE);
    return cmd ? 0 : 2;
  }
  if (cmd === '--version' || cmd === '-V' || cmd === 'version') {
    io.out(`${VERSION}\n`);
    return 0;
  }
  if (cmd === 'doctor') {
    const report = await doctor({ run: io.run, env: io.env, nodeVersion: io.nodeVersion, c2pa: await detectC2pa(io.env) });
    print(report, formatDoctor(report));
    return report.ok ? 0 : 1;
  }
  if (cmd === 'env') {
    const ocr = ocrAdapter();
    if (ocr.built && ocr.path) {
      io.out(`export POPOST_OCR_CMD="${ocr.path}"\n`);
      return 0;
    }
    io.err(`rk env: chưa có adapter nào được build${ocr.fix ? ` (${ocr.fix})` : ''}\n`);
    return 1;
  }
  if (cmd === 'setup') {
    const r = await setup({ run: io.run, env: io.env, yes: flags.yes === true });
    print(r, formatSetup(r));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'quote') {
    const dir = words[0];
    if (!dir) {
      io.err('rk quote: cần thư mục template (thư mục mà popost video template save đã viết)\n');
      return 2;
    }
    const tpl = readTemplate(resolve(dir));
    const q = await quoteWith(io.run, io.env, tpl, opt(flags.model));
    print(q, formatQuote(q, tpl));
    return 0;
  }
  if (cmd === 'analyze') {
    const input = words[0];
    if (!input) {
      io.err('rk analyze: cần file video (hoặc link) của video mẫu\n');
      return 2;
    }
    const max = opt(flags['max-credits']);
    const r = await analyze(io.run, io.env, { input, dir: opt(flags.dir), maxCredits: max === undefined ? undefined : Number(max) });
    const text = r.ok
      ? [`rk analyze: ${r.dir}`, `  ${r.reading?.shots} cảnh, ${r.reading?.seconds} s, ${r.reading?.captionLines} dòng chữ chèn lên hình, lời nói: ${r.reading?.speech.join(', ') || 'chưa rõ'}`, ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n'
      : [`rk analyze: ${r.error}`, ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'todo') {
    const target = words[0] ?? '.';
    const r = todoReport(target);
    print(r, r.ok ? `rk todo: không còn TODO (${r.checked.length} file đã xem)\n` : [`rk todo: còn ${r.left.length} chỗ`, ...r.left.map((l) => `  ${l}`)].join('\n') + '\n');
    return r.ok ? 0 : 1;
  }
  if (cmd === 'plan') {
    const tier = opt(flags.tier) ?? 'budget';
    if (!['free', 'budget', 'premium'].includes(tier)) {
      io.err('rk plan: --tier là free, budget hoặc premium\n');
      return 2;
    }
    const dir = words[0] ?? '.';
    const formatRef = opt(flags.format);
    if (flags.format === true || (formatRef && flags.template)) {
      io.err('rk plan: --format <id> (rk format list), không dùng cùng --template\n');
      return 2;
    }
    let format: { id: string; sample: string; key: string; name?: string } | undefined;
    if (formatRef) {
      const lib = libraryDir(io.env, opt(flags.lib));
      const t = templateForPlan(lib, formatRef, resolve(dir));
      if (!t.ok) {
        io.err(`rk plan: ${t.error}\n`);
        return 1;
      }
      format = { id: t.group.id, sample: t.sample.id, key: t.group.key, ...(t.group.name !== t.group.key ? { name: t.group.name } : {}) };
    }
    const r = await plan(io.run, io.env, { dir, tier: tier as Tier, name: opt(flags.name), template: format ? 'template' : opt(flags.template), model: opt(flags.model), ...(format ? { format } : {}) });
    const text = r.ok
      ? [`rk plan: mức ${r.tier}, ${r.clips} clip, ${r.scenes} scene khởi đầu, ${r.captions} dòng chữ cần viết`, ...(r.format ? [`  định dạng ${r.format.id} (${r.format.name ?? r.format.key}), mẫu ${r.format.sample}: template chép vào template/`] : []), ...(r.files ?? []).map((f) => `  ${f}`), ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n'
      : [`rk plan: ${r.error}`, ...(r.left ?? []).map((l) => `  ${l}`), ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'make') {
    const max = opt(flags['max-credits']);
    const r = await make(io.run, io.env, {
      dir: words[0] ?? '.',
      lang: opt(flags.lang),
      agreed: opt(flags.agreed),
      confirm: flags.confirm === true,
      maxCredits: max === undefined ? undefined : Number(max),
      noWait: flags['no-wait'] === true,
      out: opt(flags.out),
    });
    const head = r.ok ? `rk make: ${r.video}` : `rk make (${r.stage}): ${r.error ?? (r.stage === 'inputs' ? 'chờ người dùng đồng ý' : 'việc tiếp theo bên dưới')}`;
    const text = [head, ...(r.credits !== undefined ? [`  tổng: ${r.credits} credits${r.unpriced ? ` (+ ${r.unpriced} mục chưa có giá)` : ''}`] : []), ...(r.sheets ?? []).map((x) => `  ảnh đầu vào: ${x}`), ...(r.pending ?? []).map((x) => `  đang sinh: ${x}`), ...(r.left ?? []).map((l) => `  ${l}`), ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'export') {
    const video = words[0];
    if (!video) {
      io.err('rk export: cần file video đã render\n');
      return 2;
    }
    const platform = opt(flags.platform) ?? 'all';
    const ids = PRESETS.map((x) => x.id) as string[];
    if (platform !== 'all' && !platform.split(',').every((x) => ids.includes(x))) {
      io.err(`rk export: --platform là ${ids.join(', ')} hoặc all\n`);
      return 2;
    }
    const safe = opt(flags.safe)?.split(',').map(Number);
    if (safe && (safe.length !== 4 || safe.some((n) => !Number.isFinite(n) || n < 0))) {
      io.err('rk export: --safe là 4 số px trên khung 1080x1920: trên,phải,dưới,trái\n');
      return 2;
    }
    const cover = opt(flags.cover);
    const r = await exportVideo(io.run, io.env, {
      video,
      dir: opt(flags.dir),
      out: opt(flags.out),
      platforms: platform === 'all' ? undefined : (platform.split(',') as Preset['id'][]),
      cover: cover === undefined ? undefined : Number(cover),
      safe,
      ...(flags['no-c2pa'] === true ? { c2pa: false } : {}),
    });
    const mark = (l: string) => (l === 'error' ? 'LỖI' : l === 'warning' ? 'xem' : 'note');
    const text = r.error
      ? `rk export: ${r.error}\n`
      : [
          `rk export: ${r.video?.width}×${r.video?.height}, ${r.video?.seconds.toFixed(1)} s`,
          ...(r.shared ?? []).map((c) => `  [${mark(c.level)}] ${c.message}`),
          ...(r.platforms ?? []).flatMap((x) => [`${x.platform}: ${x.folder}`, ...x.checks.map((c) => `  [${mark(c.level)}] ${c.message}`), ...(x.checks.length ? [] : ['  không có cảnh báo riêng'])]),
        ].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'brand') {
    const sub = words[0];
    const dir = words[1] ?? '.';
    if (sub !== 'init' && sub !== 'apply') {
      io.err('rk brand: init hoặc apply\n');
      return 2;
    }
    const r = sub === 'init' ? brandInit(dir) : await brandApply(io.run, io.env, dir, opt(flags.brand));
    const text = [r.ok ? `rk brand ${sub}: xong` : `rk brand ${sub}: ${r.error}`, ...(r.set ?? []).map((x) => `  đặt ${x}`), ...(r.left ?? []).map((x) => `  ${x}`), ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'variants') {
    const r = await variants(io.run, io.env, { dir: words[0] ?? '.', file: opt(flags.file) });
    const text = [
      r.error ? `rk variants: ${r.error}` : `rk variants: ${(r.variants ?? []).filter((v) => v.ok).length}/${(r.variants ?? []).length} bản đã render`,
      ...(r.left ?? []).map((x) => `  ${x}`),
      ...(r.variants ?? []).map((v) => (v.ok ? `  ${v.name}: ${v.video}` : `  ${v.name}: LỖI ${v.error}`)),
      ...(r.sheet ? [`  ảnh so sánh: ${r.sheet}`] : []),
      ...(r.next ?? []).map((n) => `- ${n}`),
    ].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'publish') {
    const sub = words[0];
    const work = resolve(opt(flags.dir) ?? '.');
    if (sub === 'add') {
      const folder = words[1];
      if (!folder) {
        io.err('rk publish add: cần thư mục do rk export viết (export/<nền tảng>)\n');
        return 2;
      }
      const mode = opt(flags.mode) ?? 'draft';
      if (mode !== 'draft' && mode !== 'direct') {
        io.err('rk publish add: --mode là draft hoặc direct\n');
        return 2;
      }
      const r = addToQueue({ work, folder, at: opt(flags.at), mode, privacy: opt(flags.privacy) });
      print(r, r.ok ? `rk publish add: ${r.item?.id} lúc ${r.item?.at} (${r.item?.mode}${r.item?.isAigc ? ', nhãn AI' : ''})\n` : ['rk publish add: chưa thêm được', ...r.problems.map((p) => `  ${p}`)].join('\n') + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'list') {
      const q = readQueue(work);
      const pending = aiPending(q);
      const label = (x: (typeof q)[number]) => (!x.isAigc ? '' : x.aiLabel === 'api' ? '  nhãn AI: qua API' : x.aiConfirmedAt ? '  nhãn AI: đã xác nhận' : pending.includes(x) ? '  nhãn AI: CHỜ XÁC NHẬN' : '');
      print(q, q.length
        ? [
            ...q.map((x) => `${x.id}  ${x.state}  ${x.at}  ${x.platform}/${x.mode}${x.url ? `  ${x.url}` : x.publishId && !x.publishId.startsWith('outbox-') ? `  ${x.publishId}` : ''}${label(x)}${x.lastError ? `  (${x.lastError})` : ''}`),
            ...(pending.length ? ['', `Bài có clip AI chưa có nhãn: bật nhãn nội dung AI trong app rồi chạy rk publish confirm <bài> --ai-label (${pending.map((x) => x.id).join(', ')})`] : []),
          ].join('\n') + '\n'
        : 'rk publish: hàng đợi trống\n');
      return 0;
    }
    if (sub === 'confirm') {
      const id = words[1];
      if (!id || flags['ai-label'] !== true) {
        io.err('rk publish confirm: cần <bài> --ai-label (xác nhận đã bật nhãn nội dung AI trong app)\n');
        return 2;
      }
      const r = confirmAiLabel(work, id);
      print(r, r.ok ? `rk publish confirm: ${id} đã có nhãn AI\n` : ['rk publish confirm: chưa ghi được', ...r.problems.map((x) => `  ${x}`)].join('\n') + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'run') {
      const live = flags.live === true;
      const r = await runQueue(work, connectorChooser(work, live, io.env));
      // a draft in the TikTok inbox carries no caption through the API: the creator pastes it when finishing the post
      const inbox = readQueue(work).filter((x) => r.ran.some((y) => y.id === x.id && y.state === 'inbox'));
      print(r, [
        `rk publish run${live ? ' (live)' : ' (outbox: không gửi gì ra ngoài)'}: ${r.ran.length} mục, ${r.waiting} mục chưa tới giờ`,
        ...r.ran.map((x) => `  ${x.id}: ${x.state} qua ${x.connector}${x.url ? ` ${x.url}` : ''}${x.error ? ` (${x.error})` : ''}${x.note ? `\n    ${x.note}` : ''}`),
        ...inbox.flatMap((x) => [`  ${x.id} đã vào hộp thư TikTok: mở app, hoàn tất bài và dán chú thích:`, ...x.title.split('\n').map((l) => `    ${l}`)]),
        ...aiPending(readQueue(work)).filter((x) => r.ran.some((y) => y.id === x.id)).map((x) => `  ${x.id} có clip AI: bật nhãn nội dung AI khi hoàn tất bài (${x.platform === 'tiktok' ? 'TikTok: "AI-generated content"' : x.platform === 'reels' ? 'Instagram: "AI info"' : 'YouTube: "Altered or synthetic content"'}), rồi rk publish confirm ${x.id} --ai-label`),
      ].join('\n') + '\n');
      return r.ran.some((x) => x.state === 'failed') ? 1 : 0;
    }
    io.err('rk publish: add, list, run hoặc confirm\n');
    return 2;
  }
  if (cmd === 'metrics') {
    const sub = words[0] ?? 'list';
    const work = resolve(opt(flags.dir) ?? '.');
    /** whole numbers; 1.234.567 and 1,234,567 are read as 1234567 */
    const counts = (names: readonly string[]) => {
      const out: Record<string, number> = {};
      const bad: string[] = [];
      for (const n of names) {
        const v = flags[n];
        if (v === undefined) continue;
        const digits = typeof v === 'string' ? v.replace(/[\s.,_]/g, '') : '';
        if (/^\d+$/.test(digits)) out[n] = Number(digits);
        else bad.push(`--${n} ${typeof v === 'string' ? v : ''}`.trim());
      }
      return { out, bad };
    };
    if (sub === 'list') {
      const store = readMetrics(work);
      const rows = metricsRows(readQueue(work), store);
      const ref = store.reference;
      print({ reference: ref, rows }, [
        ref ? `video mẫu: ${fmtNum(ref.views)} lượt xem, ${fmtNum(ref.followers)} follower` : 'video mẫu: chưa có số (rk metrics ref --views N --followers N)',
        ...(rows.length
          ? rows.map((r) => `${r.id}  ngày ${r.day}  ${r.last ? `${fmtNum(r.last.views)} xem  ${fmtPct(r.engagement)} tương tác  ${fmtIndex(r.index)} so với mẫu  (đọc ${String(r.lastAgeHours).replace('.', ',')} giờ trước)` : 'chưa đọc số'}${r.due ? '  CẦN ĐỌC SỐ' : ''}  [${r.via === 'api' ? 'rk metrics fetch --live' : `rk metrics add ${r.id}`}]`)
          : ['chưa có bài nào đã đăng (rk publish run)']),
      ].join('\n') + '\n');
      return 0;
    }
    if (sub === 'ref') {
      const { out, bad } = counts(['views', 'followers', 'likes', 'comments', 'shares']);
      if (bad.length || out.views === undefined || out.followers === undefined) {
        io.err(`rk metrics ref: cần --views N --followers N (số nguyên)${bad.length ? `; không đọc được ${bad.join(', ')}` : ''}\n`);
        return 2;
      }
      setReference(work, { views: out.views, followers: out.followers, ...(out.likes !== undefined ? { likes: out.likes } : {}), ...(out.comments !== undefined ? { comments: out.comments } : {}), ...(out.shares !== undefined ? { shares: out.shares } : {}), ...(opt(flags.url) ? { url: opt(flags.url) } : {}) });
      print({ ok: true, reference: readMetrics(work).reference }, `rk metrics ref: video mẫu ${fmtNum(out.views)} lượt xem, ${fmtNum(out.followers)} follower\n`);
      return 0;
    }
    if (sub === 'add') {
      const id = words[1];
      const { out, bad } = counts(['views', 'likes', 'comments', 'shares', 'followers']);
      const avg = opt(flags['avg-watch']);
      if (avg !== undefined && !/^\d+([.,]\d+)?$/.test(avg)) bad.push(`--avg-watch ${avg}`);
      if (!id || bad.length || out.views === undefined) {
        io.err(`rk metrics add: cần <bài> --views N${bad.length ? `; không đọc được ${bad.join(', ')}` : ''}\n`);
        return 2;
      }
      const r = addManual(work, id, { ...out, views: out.views, ...(avg !== undefined ? { avgWatchSeconds: Number(avg.replace(',', '.')) } : {}), at: opt(flags.at), postedAt: opt(flags['posted-at']) });
      print(r, r.ok ? `rk metrics add: ${id} ${fmtNum(out.views)} lượt xem\n` : ['rk metrics add: chưa ghi được', ...r.problems.map((p) => `  ${p}`)].join('\n') + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'link') {
      const [, id, target] = words;
      if (!id || !target) {
        io.err('rk metrics link: cần <bài> <id hoặc link>\n');
        return 2;
      }
      const r = linkPost(work, id, target);
      print(r, r.ok ? `rk metrics link: ${id} → ${r.postId}\n` : ['rk metrics link: chưa ghi được', ...r.problems.map((p) => `  ${p}`)].join('\n') + '\n');
      return r.ok ? 0 : 1;
    }
    if (sub === 'fetch') {
      const live = flags.live === true;
      try {
        let clients: Clients | undefined;
        if (live) {
          const missing: Record<string, string> = {};
          const make = <T>(platform: string, f: () => T): T | undefined => {
            try {
              return f();
            } catch (e) {
              missing[platform] = e instanceof Error ? e.message : String(e);
              return undefined;
            }
          };
          clients = { tiktok: make('tiktok', () => tiktokClient(io.env)), meta: make('reels', () => metaClient(io.env)), youtube: make('shorts', () => youtubeClient(io.env)), missing };
        }
        const r = await fetchMetrics(work, clients);
        print(r, [
          live ? `rk metrics fetch (live): ${r.read.length} bài có số mới` : `rk metrics fetch (không gửi gì ra ngoài): ${r.requests.length} yêu cầu sẽ gửi khi có --live`,
          ...(live ? [] : r.requests.map((q) => `  ${q.method} ${q.endpoint}${q.body ? ` ${JSON.stringify(q.body)}` : ''}`)),
          ...r.read.map((x) => `  ${x.id}: ${fmtNum(x.views)} lượt xem`),
          ...r.linked.map((x) => `  ${x.id}: đã có id bài đăng ${x.postId}`),
          ...(r.unlinked.length ? [`  chưa có id bài đăng (rk metrics link <bài> <link TikTok>): ${r.unlinked.join(', ')}`] : []),
          ...(r.missing.length ? [`  TikTok không trả (đã xoá, riêng tư, hoặc đăng từ tài khoản khác): ${r.missing.join(', ')}`] : []),
          ...(r.manual.length ? [`  nhập tay (rk metrics add <bài> --views N): ${r.manual.join(', ')}`] : []),
          ...r.notes.map((n) => `  ${n}`),
        ].join('\n') + '\n');
        return 0;
      } catch (e) {
        io.err(`rk metrics fetch: ${e instanceof Error ? e.message : String(e)}\n`);
        return 1;
      }
    }
    io.err('rk metrics: list, ref, add, link hoặc fetch\n');
    return 2;
  }
  if (cmd === 'report') {
    const r = writeReport(words[0] ?? '.', { post: opt(flags.post) });
    print(r, r.ok ? [`rk report: ${r.dir}/index.html`, ...(r.files ?? []).slice(2).map((f) => `  ${f}`), ...(r.report?.notes ?? []).map((n) => `- ${n}`)].join('\n') + '\n' : `rk report: ${r.error}\n`);
    return r.code;
  }
  if (cmd === 'card') {
    const input = words[0];
    if (!input) {
      io.err('rk card: cần file video, postbundle.json (popost link parse) hoặc thư mục rk analyze đã đọc\n');
      return 2;
    }
    const r = await makeCard(io.run, io.env, { input, dir: opt(flags.dir) });
    const c = r.card;
    print(r, r.ok && c
      ? [
          `rk card: ${r.dir}/card.html (${c.elapsedSeconds !== undefined ? vi(c.elapsedSeconds) : '?'} s, 0 credits)`,
          `  mở đầu: ${c.hook.text ? `${c.hook.kind}: "${c.hook.text}"` : 'không có chữ'}`,
          `  ${c.shots} cảnh, ${vi(c.seconds)} s, ${vi(c.pace.secondsPerShot)} s/cảnh, ${vi(c.pace.cutsPer10s)} lần cắt/10 s; ${c.text.lines} dòng chữ${c.text.position ? ` (${c.text.position})` : ''}; lời nói: ${speechText(c.speech)}`,
          `  độ khó: ${c.difficulty.level} (${c.difficulty.reasons.join('; ')})`,
          ...(c.cost ? [`  chi phí: 0 đồng ${c.cost.free} · tiết kiệm ${c.cost.budget} · cao cấp ${c.cost.premium} credits`] : []),
        ].join('\n') + '\n'
      : `rk card: ${r.error}\n`);
    return r.code;
  }
  if (cmd === 'radar') {
    const sub = words[0];
    const dir = resolve(opt(flags.dir) ?? 'radar');
    if (sub === 'add') {
      const inputs = words.slice(1);
      const followers = opt(flags.followers);
      if (!inputs.length || (followers !== undefined && !/^\d[\d.,]*$/.test(followers))) {
        io.err('rk radar add: cần ít nhất một file CSV, danh sách link, postbundle.json hoặc thư mục; --followers là số\n');
        return 2;
      }
      const r = addSources(dir, inputs, { niche: opt(flags.niche), followers: followers ? Number(followers.replace(/[.,]/g, '')) : undefined, at: opt(flags.at) });
      print(r, [`rk radar add: ${r.added} video mới, ${r.measured} lần đo${r.waiting ? `, ${r.waiting} link chưa có số liệu` : ''} (${dir}/radar.json)`, ...r.problems.map((p) => `  ${p}`)].join('\n') + '\n');
      return r.problems.length && !r.measured && !r.added ? 1 : 0;
    }
    if (sub === 'top') {
      const week = opt(flags.week);
      const days = opt(flags.days);
      if ((week && !/^\d{4}-W\d{2}$/.test(week)) || (days && !/^\d+$/.test(days))) {
        io.err('rk radar top: --week dạng 2026-W52, --days là số ngày\n');
        return 2;
      }
      const t = top(readRadar(dir), { niche: opt(flags.niche), week, days: days ? Number(days) : undefined, limit: opt(flags.limit) ? Number(opt(flags.limit)) : undefined });
      const files = writeTop(dir, t, week ?? weekOf(new Date()));
      print({ ...t, files }, [
        `rk radar top: ${t.window.label} → ${files[0]}`,
        ...t.niches.flatMap((n) => [`${n.niche}:`, ...n.ranked.map((r) => `  ${String(r.rank).padStart(2)}. ${fmtScore(r.score).padStart(6)}  ${new Intl.NumberFormat('vi-VN').format(r.views).padStart(11)} xem  ${(r.item.title ?? r.item.url ?? r.item.id).slice(0, 60)}`)]),
        ...(t.niches.length ? [] : ['  chưa có video nào có số liệu trong khoảng này']),
        ...(t.waiting ? [`  ${t.waiting} link chưa có số liệu: thêm CSV có lượt xem và follower, hoặc popost link parse (có phí) rồi rk radar add <thư mục>`] : []),
      ].join('\n') + '\n');
      return 0;
    }
    if (sub === 'cards') {
      const r = await radarCards(io.run, io.env, dir, { niche: opt(flags.niche), week: opt(flags.week), days: opt(flags.days) ? Number(opt(flags.days)) : undefined, limit: opt(flags.limit) ? Number(opt(flags.limit)) : undefined });
      print(r, [`rk radar cards: ${r.made.length} thẻ mới (0 credits)`, ...r.made.map((m) => `  ${m.dir}/card.html${m.seconds !== undefined ? ` (${m.seconds} s)` : ''}`), ...r.failed.map((f) => `  ${f.id}: ${f.error}`), ...(r.noVideo ? [`  ${r.noVideo} video đứng đầu chưa có file trên máy (chỉ có số liệu)`] : [])].join('\n') + '\n');
      return r.failed.length ? 1 : 0;
    }
    io.err('rk radar: add, top hoặc cards\n');
    return 2;
  }
  if (cmd === 'format') {
    const sub = words[0];
    const lib = libraryDir(io.env, opt(flags.lib));
    const sig = (s: Signature): string => `${s.shots} cảnh, ${vi(s.seconds)} s, ${vi(s.secondsPerShot)} s/cảnh; ${needsText(s.needs)}; ${s.lines} dòng chữ${s.position ? ` (${s.position})` : ''}${s.frame ? `; khung: ${s.frame}` : ''}${s.reveal ? `; chữ hiện: ${s.reveal}` : ''}; lời nói: ${speechText(s.speech)}`;
    if (sub === 'add') {
      const input = words[1];
      if (!input) {
        io.err('rk format add: cần thư mục remake (có template/) hoặc thư mục template (popost video template save)\n');
        return 2;
      }
      const r = await addFormat(io.run, io.env, lib, input, { name: opt(flags.name), reference: opt(flags.reference), remake: opt(flags.remake) });
      print(r, r.ok && r.sample && r.group
        ? [
            `rk format add: ${r.replaced ? 'cập nhật' : 'thêm'} mẫu ${r.sample.id} vào định dạng ${r.group.id} (${r.group.samples.length} mẫu)`,
            `  ${r.group.name}`,
            `  ${sig(r.sample.signature)}`,
            `  video mẫu: ${r.sample.reference?.video ?? r.sample.reference?.url ?? 'chưa có'} · remake mẫu: ${r.sample.remake ?? 'chưa có'}`,
            `  ${lib}/index.html`,
            ...r.notes.map((n) => `- ${n}`),
          ].join('\n') + '\n'
        : `rk format add: ${r.error}\n`);
      return r.code;
    }
    if (sub === 'list') {
      const l = readLibrary(lib);
      const groups = formatsOf(l);
      const page = writeLibraryPage(lib);
      print({ dir: lib, page, goal: GOAL, formats: groups }, [
        `rk format list: ${groups.length} định dạng, ${Object.keys(l.samples).length} mẫu; ${groups.filter((g) => g.complete).length}/${GOAL} định dạng có đủ video mẫu và remake mẫu → ${page}`,
        ...groups.flatMap((g) => [
          `${g.id}  ${g.name}${g.complete ? '' : '  (thiếu video mẫu hoặc remake mẫu)'}`,
          ...g.samples.map((s) => `    ${s.id}: ${s.name} · ${sig(s.signature)}`),
        ]),
        ...(groups.length ? [] : ['  thư viện trống: rk format add <thư mục remake>']),
      ].join('\n') + '\n');
      return 0;
    }
    if (sub === 'match') {
      const input = words[1];
      const limit = opt(flags.limit);
      if (!input || (limit !== undefined && !/^\d+$/.test(limit))) {
        io.err('rk format match: cần video, postbundle.json, thư mục rk analyze hoặc thư mục template; --limit là số\n');
        return 2;
      }
      const s = await signatureOfInput(io.run, io.env, input, { dir: opt(flags.dir) });
      if (!s.ok || !s.signature) {
        print(s, `rk format match: ${s.error}\n`);
        return s.code || 1;
      }
      const matches = matchFormats(readLibrary(lib), s.signature, limit ? Number(limit) : 3);
      const best = matches[0];
      const target = s.dir ?? '<thư mục mới>';
      const next = best && best.verdict !== 'khác'
        ? `rk plan <thư mục mới> --format ${best.sample.id}${best.verdict === 'gần giống' ? ' (rồi sửa phần khác trong PLAN.md và scene)' : ''}`
        : s.dir ? `chưa có định dạng giống: đọc tiếp ${target} (ANALYZE.md), rk plan ${target}, rồi rk format add ${target}` : 'chưa có định dạng giống';
      print({ ...s, matches, next }, [
        `rk format match: ${sig(s.signature)}${s.signature.from === 'reading' ? ' (từ bản đọc miễn phí)' : ''}`,
        ...matches.map((m) => `  ${String(Math.round(m.score * 100)).padStart(3)}%  ${m.verdict.padEnd(9)} ${m.group.id} ${m.group.name} · mẫu ${m.sample.id}${m.differences.length ? `\n        khác: ${m.differences.slice(0, 3).join('; ')}` : ''}`),
        ...(matches.length ? [] : [`  thư viện ${lib} trống`]),
        `- ${next}`,
      ].join('\n') + '\n');
      return 0;
    }
    if (sub === 'name') {
      const [, ref, ...nameWords] = words;
      if (!ref || !nameWords.length) {
        io.err('rk format name: <id định dạng hoặc mẫu> <tên>\n');
        return 2;
      }
      const g = nameFormat(lib, ref, nameWords.join(' '));
      print(g ?? { error: 'not found' }, g ? `rk format name: ${g.id} → ${g.name}\n` : `rk format name: không có '${ref}' trong ${lib}\n`);
      return g ? 0 : 1;
    }
    if (sub === 'remove') {
      const id = words[1];
      if (!id) {
        io.err('rk format remove: <id mẫu>\n');
        return 2;
      }
      const gone = removeSample(lib, id);
      print({ removed: gone }, gone ? `rk format remove: đã bỏ mẫu ${id}\n` : `rk format remove: không có mẫu '${id}' trong ${lib}\n`);
      return gone ? 0 : 1;
    }
    io.err('rk format: add, list, match, name hoặc remove\n');
    return 2;
  }
  if (cmd === 'batch') {
    const sub = words[0];
    const dir = words[1];
    if (!sub || !['new', 'prepare', 'status', 'run'].includes(sub)) {
      io.err('rk batch: new, prepare, status hoặc run\n');
      return 2;
    }
    if (!dir) {
      io.err(`rk batch ${sub}: cần thư mục lô\n`);
      return 2;
    }
    const num = (name: string): number | undefined | null => {
      const v = opt(flags[name]);
      if (v === undefined) return flags[name] === true ? null : undefined;
      return /^\d+(\.\d+)?$/.test(v) ? Number(v) : null;
    };
    if (sub === 'new') {
      const tier = opt(flags.tier) ?? 'budget';
      const [limit, count] = [num('limit'), num('count')];
      if (!['free', 'budget', 'premium'].includes(tier) || limit === null || count === null || flags.format === true) {
        io.err('rk batch new: --tier free|budget|premium, --limit và --count là số, --format <id định dạng>\n');
        return 2;
      }
      const format = opt(flags.format);
      const r = newBatch(dir, { from: words.slice(2), ...(format ? { format, count: count ?? 1, lib: libraryDir(io.env, opt(flags.lib)) } : {}), ...(limit !== undefined ? { limit } : {}), niche: opt(flags.niche), tier: tier as 'free' | 'budget' | 'premium' });
      print(r, r.ok
        ? [`rk batch new: thêm ${r.added.length} video, lô có ${r.total} video → ${resolve(dir)}/batch.json`, ...r.added.map((x) => `  ${x}`), ...r.skipped.map((x) => `  bỏ qua: ${x}`), `- rk batch prepare ${dir}: chạy mọi bước miễn phí (đọc video, lập kế hoạch, báo giá)`].join('\n') + '\n'
        : [`rk batch new: ${r.error}`, ...r.skipped.map((x) => `  bỏ qua: ${x}`)].join('\n') + '\n');
      return r.code;
    }
    if (sub === 'prepare') {
      const r = await prepare(io.run, io.env, dir, { lang: opt(flags.lang) });
      if ('error' in r) {
        io.err(`rk batch prepare: ${r.error}\n`);
        return 1;
      }
      print(r, [
        `rk batch prepare: ${r.batch.items.length} video; ${r.priced} chờ duyệt (${r.total} credits${r.unpriced ? `, ${r.unpriced} video có clip chưa có giá` : ''}), ${r.agent} chờ agent viết`,
        ...r.batch.items.map((i) => `  ${i.id.padEnd(30)} ${stateText(i)}${i.credits !== undefined && (i.stage === 'priced' || i.stage === 'ready') ? `, ${priceText(i)}` : ''}${i.note ? `\n      ${i.note}` : ''}${(i.left ?? []).slice(0, 3).map((l) => `\n      ${l}`).join('')}`),
        `  tin duyệt: ${r.summary}`,
        `  trang lô: ${r.page}`,
        ...(r.priced ? [`- Gửi người dùng MỘT tin: nội dung summary.md (từng video, prompt, credits, ảnh đầu vào) và tổng ${r.total} credits; chưa tốn gì.`, `- Khi họ đồng ý: rk batch run ${dir} --agreed "<lời họ>"${r.unpriced ? ' --per-video <mức tối đa mỗi video họ đồng ý>' : ''} --confirm --budget <trần họ đồng ý>`] : []),
        ...(r.agent ? [`- Video chờ agent: điền theo ghi chú (rk todo <thư mục>), rồi chạy lại rk batch prepare ${dir}`] : []),
      ].join('\n') + '\n');
      return r.priced ? 3 : r.agent ? 1 : 0;
    }
    if (sub === 'status') {
      const b = readBatch(resolve(dir));
      if (!b) {
        io.err(`rk batch status: không có ${resolve(dir)}/batch.json\n`);
        return 1;
      }
      const page = writePage(resolve(dir), b);
      print({ ...b, spent: spentOf(b), page }, [
        `rk batch status: ${b.items.length} video, đã tiêu ${spentOf(b)}${b.budget !== undefined ? ` / trần ${b.budget}` : ''} credits → ${page}`,
        ...b.items.map((i) => `  ${i.id.padEnd(30)} ${stateText(i)}${i.credits !== undefined && !['rendered', 'running', 'pending'].includes(i.stage) ? `, ${priceText(i)}` : ''}${i.charged !== undefined ? `, đã tiêu ${i.charged}${i.uncertain ? '*' : ''}` : ''}${i.video ? `\n      ${i.video}` : ''}${i.note ? `\n      ${i.note}` : ''}`),
      ].join('\n') + '\n');
      return 0;
    }
    const [budget, every, hours, perVideo] = [num('budget'), num('every'), num('hours'), num('per-video')];
    if (budget === null || every === null || hours === null || perVideo === null || flags.agreed === true) {
      io.err('rk batch run: --budget, --per-video, --every, --hours là số; --agreed "<lời người dùng>"\n');
      return 2;
    }
    const r = await runBatch(io.run, io.env, dir, { agreed: opt(flags.agreed), confirm: flags.confirm === true, ...(budget !== undefined ? { budget } : {}), ...(perVideo !== undefined ? { perVideo } : {}), ...(every !== undefined ? { every } : {}), ...(hours !== undefined ? { hours } : {}), lang: opt(flags.lang) });
    const text = r.error
      ? `rk batch run: ${r.error}\n`
      : r.plan
        ? [`rk batch run (chưa --confirm, không gửi gì): ${r.plan.length} video đã duyệt chờ chạy${r.budget !== undefined ? `, trần ${r.budget}` : ''}, đã tiêu ${r.spent}`, ...r.plan.map((x) => `  ${x.id.padEnd(30)} ${x.credits} credits${x.fits ? '' : '  (không vừa trần)'}`), ...r.unapproved.map((x) => `  ${x.padEnd(30)} chưa duyệt`), ...(r.next ?? []).map((n) => `- ${n}`)].join('\n') + '\n'
        : [
            `rk batch run: ${r.rendered.length} đã render, ${r.pending.length} clip đang sinh, ${r.failed.length} dừng, ${r.overBudget.length} vượt trần; đã tiêu ${r.spent} / trần ${r.budget} credits${r.balance !== null && r.balance !== undefined ? ` (số dư lúc bắt đầu ${r.balance})` : ''}`,
            ...(r.batch?.items ?? []).map((i) => `  ${i.id.padEnd(30)} ${STAGE_TEXT[i.stage]}${i.charged !== undefined ? `, đã tiêu ${i.charged}${i.uncertain ? '*' : ''}` : ''}${i.note ? `\n      ${i.note}` : ''}`),
            `  trang lô: ${r.page}`,
            ...(r.next ?? []).map((n) => `- ${n}`),
          ].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'localize') {
    const langs = opt(flags.lang);
    const max = opt(flags['max-credits']);
    const voiceFlag = opt(flags.voice);
    const voices = voiceFlag ? Object.fromEntries(voiceFlag.split(',').map((p) => p.split('=')).filter((p) => p.length === 2 && p[0] && p[1]).map(([l, v]) => [(l as string).trim().toLowerCase(), (v as string).trim()])) : {};
    if (!langs || (max !== undefined && !/^\d+(\.\d+)?$/.test(max)) || (voiceFlag && !Object.keys(voices).length) || flags.from === true) {
      io.err('rk localize: --lang en,zh (mã ngôn ngữ), --from vi, --voice en=TÊN,zh=TÊN, --max-credits là số\n');
      return 2;
    }
    const r = await localize(io.run, io.env, {
      dir: words[0] ?? '.',
      langs: langs.split(','),
      from: opt(flags.from),
      speak: flags.speak === true,
      voices,
      ...(opt(flags['voice-asked']) ? { voiceAsked: opt(flags['voice-asked']) } : {}),
      confirm: flags.confirm === true,
      ...(max !== undefined ? { maxCredits: Number(max) } : {}),
      export: flags['no-export'] !== true,
    });
    const stage = { translate: 'chờ dịch', rendered: 'đã dựng', price: 'chờ đồng ý giá giọng', failed: 'dừng' } as const;
    const text = r.error
      ? `rk localize: ${r.error}\n`
      : [
          `rk localize: ${r.strings} dòng chữ → ${r.sheet}`,
          ...r.langs.flatMap((l) => [
            `  ${langName(l.lang)} (${l.lang}): ${stage[l.stage]}${l.stage === 'translate' ? `, còn ${l.left?.length} dòng` : ''}${l.video ? ` → ${l.video}` : ''}${l.scenes ? `, ${l.scenes} chữ trong scene đã thay` : ''}${l.footage?.length ? `, ${l.footage.length} file cảnh quay riêng` : ''}`,
            ...(l.error ? [`      ${l.error}`] : []),
            ...(l.long ?? []).map((x) => `      dài: ${x}`),
            ...(l.warnings ?? []).map((x) => `      xem: ${x}`),
            ...(l.stage === 'failed' ? (l.left ?? []).slice(0, 5).map((x) => `      ${x}`) : []),
          ]),
          ...(r.page ? [`  trang so sánh: ${r.page}`] : []),
          ...r.notes.map((n) => `- ${n}`),
          ...r.next.map((n) => `- ${n}`),
        ].join('\n') + '\n';
    print(r, text);
    return r.code;
  }
  if (cmd === 'animatic') {
    const dir = resolve(words[0] ?? '.');
    const tpl = readTemplate(resolve(dir, opt(flags.template) ?? 'template'));
    const r = await animatic(io.run, io.env, tpl, { dir, template: opt(flags.template), fill: opt(flags.fill), project: opt(flags.project), out: opt(flags.out) });
    const text = r.ok
      ? [`rk animatic: ${r.draft}${r.frames ? ` (${r.frames} khung)` : ''}`, ...r.placeholders.map((p) => `  giữ chỗ ${p.file}: ${p.seconds} s cho cảnh ${p.shots.map((i) => i + 1).join(', ')}`), r.next ?? ''].join('\n') + '\n'
      : `rk animatic: ${r.error}\n`;
    print(r, text);
    return r.ok ? 0 : 1;
  }
  io.err(`rk: lệnh không có '${cmd}'\n${USAGE}`);
  return 2;
};

export const defaultIo = (): Io => ({
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  env: process.env,
  run: runPopost,
  nodeVersion: process.version,
});
