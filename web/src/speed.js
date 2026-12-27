// 計測ページ: 書き出し本体のやり方をいくつか、同じ動画・同じコマ数で動かして速さと色を比べる。
// コマ枠の調べ方や色合わせは app.js の関数をそのまま使う（build-speed.sh が .film.js に抜き出す）
import {
  VideoSampleSink, VideoSampleSource, VideoSample, canEncodeVideo,
} from 'mediabunny';
import {
  Input, ALL_FORMATS, BlobSource, CanvasSink, Output, Mp4OutputFormat, BufferTarget, CanvasSource, QUALITY_VERY_HIGH,
  openClip, release, survey, gapScores, stdPitch, trackTop, rowProfile, signature, frameDiff, drawAbove, drawBelow, gapColor, blackShift,
} from './.film.js';

const $ = (s) => document.querySelector(s);
const MAX_FRAMES = 90, SKIP = 15, STALL_MS = 20000; // はじめの15コマは慣らしなので、時間に数えない
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (v) => { v.sort((x, y) => x - y); return v[v.length >> 1]; };

// （WebGLで全部描くやり方は、iPhoneのSafariがページごと落ちたので外した）
const METHODS = [
  { id: 'A', name: '今のやり方', codec: 'avc', make: canvasPipe(false) },
  { id: 'E', name: '調べる処理をまとめる', codec: 'avc', make: canvasPipe(true) },
  { id: 'F', name: '画像に変えずに直接つなぐ', codec: 'avc', make: rawPipe },
  { id: 'G', name: 'F＋HEVC', codec: 'hevc', make: rawPipe },
];

// ---------- 今のアプリの描き方（A）と、縮小をGPUに任せて読み戻しを1回にまとめる描き方（E） ----------
function canvasPipe(gpu) {
  return (W, H, pitch, codec) => {
    const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
    const canvas = mk(), pool = Array.from({ length: 4 }, mk), used = new Set();
    const ctx = canvas.getContext('2d', gpu ? {} : { willReadFrequently: true });
    const scratch = document.createElement('canvas'), small = document.createElement('canvas'), sigCv = document.createElement('canvas');
    const src = new CanvasSource(canvas, { codec, bitrate: QUALITY_VERY_HIGH });
    let pi = 0;
    // 引き算は「反転 → 足す → 反転」。足し算も引き算も 0〜255 で止まるので、画素を直接足すのと同じ結果になる
    const shiftBlack = (y, h, s) => {
      if (!s || h <= 0) return;
      const fill = (op, c) => { ctx.globalCompositeOperation = op; ctx.fillStyle = c; ctx.fillRect(0, y, W, h); };
      const add = s.map((v) => Math.max(0, v)), sub = s.map((v) => Math.max(0, -v));
      if (sub.some(Boolean)) { fill('difference', '#fff'); fill('lighter', `rgb(${sub})`); fill('difference', '#fff'); }
      if (add.some(Boolean)) fill('lighter', `rgb(${add})`);
      ctx.globalCompositeOperation = 'source-over';
    };
    // 全体の縮小(320x240)・右端の黒(8x96)・コマ枠を探す帯(320xH) を1枚に並べて、一度に読む
    const sheet = document.createElement('canvas'), LW = 328; let data = null;
    if (gpu) { sheet.width = LW; sheet.height = 240 + H; }
    const lookOnce = (cv) => {
      const c = sheet.getContext('2d'), x0 = Math.floor(W * 0.26), x1 = Math.floor(W * 0.83);
      c.drawImage(cv, 0, 0, W, H, 0, 0, 320, 240);
      c.drawImage(cv, Math.round(W * 0.935), 0, Math.round(W * 0.05), H, 320, 0, 8, 96);
      c.drawImage(cv, x0, 0, x1 - x0, H, 0, 240, 320, H);
      data = c.getImageData(0, 0, LW, 240 + H).data;
      const g = new Uint8Array(320 * 240 * 3);
      for (let y = 0, j = 0; y < 240; y++) for (let x = 0, i = y * LW * 4; x < 320; x++, i += 4) { g[j++] = data[i]; g[j++] = data[i + 1]; g[j++] = data[i + 2]; }
      return g;
    };
    const measured = () => {
      const profile = new Float32Array(H), ch = [[], [], []];
      for (let y = 0; y < H; y++) {
        let sum = 0;
        for (let x = 0, i = (240 + y) * LW * 4; x < 320; x++, i += 4) sum += data[i] + data[i + 1] + data[i + 2];
        profile[y] = sum / 960;
      }
      for (let y = 0; y < 96; y++) for (let x = 0, i = (y * LW + 320) * 4; x < 8; x++, i += 4) for (let c = 0; c < 3; c++) ch[c].push(data[i + c]);
      return { profile, black: ch.map(median) };
    };
    return {
      src,
      open: (vt) => new CanvasSink(vt, { width: W, height: H, fit: 'cover', poolSize: 2 }).canvases(),
      look(wc) { used.add(wc.canvas); return gpu ? lookOnce(wc.canvas) : signature(wc.canvas, W, H, sigCv); },
      keep(wc) {
        const cv = pool[pi++ % pool.length];
        cv.getContext('2d').drawImage(wc.canvas, 0, 0, W, H);
        if (gpu) return { cv, ...measured() };
        return { cv, profile: rowProfile(cv, W, H, scratch), black: gapColor(cv, W, H, small) };
      },
      draw(cur, up, down) {
        ctx.drawImage(cur.cv, 0, 0, W, H);
        const a = blackShift(cur, up), b = blackShift(cur, down);
        drawAbove(ctx, W, pitch, cur.top, up.cv, up.top, gpu ? null : a);
        drawBelow(ctx, W, H, pitch, cur.top, down.cv, down.top, gpu ? null : b);
        if (gpu) { const y = Math.round(cur.top + pitch); shiftBlack(0, Math.round(cur.top), a); shiftBlack(y, H - y, b); }
      },
      add: (t, d) => src.add(t, d),
      close: () => release([canvas, sheet, ...pool, ...used]),
    };
  };
}

// ---------- 画像に変えずに直接つなぐ（F・G） ----------
// 動画の中身は「明るさ(Y)＋色(U,V)」で入っている。キャンバス（RGB）を通さず、そのまま上下の帯を入れ替えて渡す
function rawPipe(W, H, pitch, codec) {
  const src = new VideoSampleSource({ codec, bitrate: QUALITY_VERY_HIGH });
  const pool = [null, null, null, null];
  let pi = 0, out = null, format = '', layout = null, color = null, P = null;
  const range = (n, from, to) => Array.from({ length: n }, (_, k) => Math.min(to - 1, Math.floor(from + (to - from) * (k + 0.5) / n)));
  const x9 = range(960, 0, W), y9 = range(720, 0, H); // 320x240 の1マスにつき 3x3 か所を見る
  const setup = (lay) => {
    layout = lay.map(({ offset, stride }) => ({ offset, stride }));
    const [y, u, v] = layout;
    // P: Y・U・V それぞれの 開始位置 / 1行の長さ / 間隔。NV12 は U と V が交互に並ぶ
    if (format === 'NV12') P = [{ o: y.offset, s: y.stride, d: 1 }, { o: u.offset, s: u.stride, d: 2 }, { o: u.offset + 1, s: u.stride, d: 2 }];
    else if (format === 'I420') P = [{ o: y.offset, s: y.stride, d: 1 }, { o: u.offset, s: u.stride, d: 1 }, { o: v.offset, s: v.stride, d: 1 }];
    else throw new Error('この動画の形式（' + format + '）には対応していません');
  };
  const scale = () => (color.fullRange ? [1, 0, 1] : [255 / 219, 16, 255 / 224]);
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  // nb の from 行目からを、出来上がりの at 行目から n 行分写す。add は明るさ・色ごとの足し算（黒を合わせる）
  const paste = (nb, from, at, n, add) => {
    const tables = add.map((k) => (k ? Uint8Array.from({ length: 256 }, (_, i) => clamp(i + k)) : null));
    P.forEach((p, c) => {
      const half = c ? 1 : 0, a = at + half >> half, b = at + n + half >> half, sy = from >> half, w = W >> half, t = tables[c];
      for (let y = a, k = 0; y < b; y++, k++) {
        const i = p.o + Math.min((H >> half) - 1, sy + k) * p.s, j = p.o + y * p.s;
        if (!t && p.d === 1) out.set(nb.subarray(i, i + w), j);
        else for (let x = 0; x < w * p.d; x += p.d) out[j + x] = t ? t[nb[i + x]] : nb[i + x];
      }
    });
  };
  return {
    src,
    open: (vt) => new VideoSampleSink(vt).samples(),
    async look(sample) {
      let buf;
      try {
        if (!format) { format = sample.format; const { primaries, transfer, matrix, fullRange } = sample.colorSpace; color = { primaries, transfer, matrix, fullRange }; }
        const size = sample.allocationSize(), k = pi % pool.length;
        if (!pool[k] || pool[k].length !== size) pool[k] = new Uint8Array(size);
        if (!out || out.length !== size) out = new Uint8Array(size);
        buf = pool[k];
        const lay = await sample.copyTo(buf);
        if (!P) setup(lay);
      } finally { sample.close(); }
      const [Y, U, V] = P, [ky, y0, kc] = scale(), g = new Uint8Array(320 * 240 * 3);
      for (let cy = 0, j = 0; cy < 240; cy++) {
        const r0 = Y.o + y9[cy * 3] * Y.s, r1 = Y.o + y9[cy * 3 + 1] * Y.s, r2 = Y.o + y9[cy * 3 + 2] * Y.s, h = y9[cy * 3 + 1] >> 1, ru = U.o + h * U.s, rv = V.o + h * V.s;
        for (let cx = 0; cx < 320; cx++) {
          const a = x9[cx * 3], b = x9[cx * 3 + 1], c = x9[cx * 3 + 2];
          const l = ((buf[r0 + a] + buf[r0 + b] + buf[r0 + c] + buf[r1 + a] + buf[r1 + b] + buf[r1 + c] + buf[r2 + a] + buf[r2 + b] + buf[r2 + c]) / 9 - y0) * ky;
          const u = (buf[ru + (b >> 1) * U.d] - 128) * kc, v = (buf[rv + (b >> 1) * V.d] - 128) * kc;
          g[j++] = clamp(l + 1.5748 * v); g[j++] = clamp(l - 0.1873 * u - 0.4681 * v); g[j++] = clamp(l + 1.8556 * u);
        }
      }
      return g;
    },
    keep() {
      const buf = pool[pi++ % pool.length], [Y, U, V] = P, [ky, y0, kc] = scale(), profile = new Float32Array(H), ch = [[], [], []];
      const x0 = Math.floor(W * 0.26), x1 = Math.floor(W * 0.83), n = Math.ceil((x1 - x0) / 2), c0 = x0 >> 1, c1 = x1 >> 1, cn = Math.ceil((c1 - c0) / 4);
      let tint = 0;
      for (let y = 0; y < H; y++) {
        let l = 0, u = 0, v = 0;
        for (let x = x0, r = Y.o + y * Y.s; x < x1; x += 2) l += buf[r + x];
        if (!(y & 1)) { // 赤・緑・青の平均 ＝ 明るさ ＋ 0.5561×U ＋ 0.3689×V
          for (let x = c0, r = U.o + (y >> 1) * U.s, q = V.o + (y >> 1) * V.s; x < c1; x += 4) { u += buf[r + x * U.d]; v += buf[q + x * V.d]; }
          tint = (0.5561 * (u / cn - 128) + 0.3689 * (v / cn - 128)) * kc;
        }
        profile[y] = Math.max(0, (l / n - y0) * ky + tint);
      }
      P.forEach((p, c) => { for (const y of range(96, 0, H)) for (const x of range(8, W * 0.935, W * 0.985)) ch[c].push(buf[c ? p.o + (y >> 1) * p.s + (x >> 1) * p.d : p.o + y * p.s + x]); });
      return { cv: buf, profile, black: ch.map(median) };
    },
    draw(cur, up, down) {
      const h = Math.round(cur.top), b = Math.round(cur.top + pitch);
      out.set(cur.cv);
      paste(up.cv, Math.max(0, Math.round(up.top + pitch) - h), 0, h, blackShift(cur, up));
      paste(down.cv, Math.round(down.top), b, H - b, blackShift(cur, down));
    },
    async add(t, d) {
      const s = new VideoSample(new VideoFrame(out, { format, codedWidth: W, codedHeight: H, layout, colorSpace: color, timestamp: Math.round(t * 1e6), duration: Math.round(d * 1e6) }), { timestamp: t, duration: d });
      try { await src.add(s); } finally { s.close(); }
    },
    close() {},
  };
}

// ---------- 1回分の書き出し。コマの選び方と追いかけ方は、アプリの stitch() と同じ ----------
async function runOnce(method, file, info, alive, progress) {
  const { W, H, pitch, base } = info;
  const clip = await openClip(file), pipe = method.make(W, H, pitch, method.codec);
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const ms = { look: 0, draw: 0, add: 0 };
  let done = false;
  try {
    out.addVideoTrack(pipe.src);
    let start = 0;
    await out.start();
    let prev = null, cur = null, last = null, lastSig = null, lastTop = null, converted = false, recent = [], frames = 0, t = 0, head = 0;
    const tops = [];
    for await (const raw of pipe.open(clip.vt)) {
      if (alive.stop) { raw.close?.(); throw new Error('止まりました'); }
      alive.at = performance.now();
      const d = raw.duration > 0 ? raw.duration : 1 / 30;
      const t0 = performance.now(), sig = await pipe.look(raw), diff = lastSig ? frameDiff(sig, lastSig) : null;
      let dup = false;
      if (diff != null) {
        if (diff < 0.06) dup = converted = true;
        else if (converted && recent.length >= 2) dup = diff < 0.4 * median([...recent]);
        if (!dup) { recent.push(diff); if (recent.length > 9) recent.shift(); }
      }
      if (dup) { last.d += d; ms.look += performance.now() - t0; continue; }
      lastSig = sig;
      const f = pipe.keep(raw);
      f.d = d; f.top = lastTop = trackTop(f.profile, H, pitch, base, lastTop ?? base);
      last = f; tops.push(f.top);
      ms.look += performance.now() - t0;
      if (!prev && cur) head = cur.d;
      if (prev) {
        const t1 = performance.now(); pipe.draw(cur, prev, f);
        const t2 = performance.now(); await pipe.add(t, cur.d);
        ms.draw += t2 - t1; ms.add += performance.now() - t2;
        t += cur.d; frames++;
        if (frames < 10 || frames % 10 === 0) progress(frames);
        if (frames === SKIP) start = performance.now();
        if (frames >= MAX_FRAMES) break;
      }
      prev = cur; cur = f;
    }
    if (frames < SKIP + 10) throw new Error('動画が短すぎます');
    progress(frames, '仕上げ');
    await out.finalize();
    done = true;
    const sec = (performance.now() - start) / 1000;
    return { sec, fps: (frames - SKIP) / sec, frames, length: t, head, tops, ms: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, v / frames])), buffer: out.target.buffer };
  } finally {
    if (!done) await Promise.race([out.cancel().catch(() => {}), wait(2000)]);
    clip.close();
    pipe.close();
  }
}
// 端末によっては処理が返ってこなくなることがあるので、しばらく進まなければ打ち切って次へ進む
async function guarded(method, file, info, progress) {
  const alive = { at: performance.now(), stop: false }; let timer;
  const stall = new Promise((_, no) => { timer = setInterval(() => { if (performance.now() - alive.at > STALL_MS) { alive.stop = true; no(new Error('途中で止まりました')); } }, 500); });
  const job = runOnce(method, file, info, alive, progress); job.catch(() => {});
  try { return await Promise.race([job, stall]); } finally { clearInterval(timer); }
}

// ---------- 下調べと、出来上がりの色の確認 ----------
async function inspect(file) {
  const clip = await openClip(file);
  try {
    const { vt } = clip, W = vt.displayWidth, H = vt.displayHeight, pitch = Math.round(stdPitch(H));
    const first = await vt.getFirstTimestamp(), len = await vt.computeDuration() - first;
    const { profiles } = await survey(vt, first, len, W, H, document.createElement('canvas'));
    const sums = new Float32Array(H);
    for (const m of profiles) for (const [y, s] of gapScores(m, H, pitch, 0, H).out) sums[y] += s;
    let base = null, best = -Infinity;
    for (let y = 0; y < H; y++) if (sums[y] !== 0 && sums[y] > best) { best = sums[y]; base = y; }
    if (base == null || best / profiles.length <= 1) throw new Error('フィルムのコマ枠が見つかりません。Dehancerの動画を選んでください');
    return { W, H, pitch, base, first, codec: vt.codec, len, rotated: await vt.getRotation() };
  } finally { clip.close(); }
}
async function pictures(blob, W, H, times) {
  const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS }), used = new Set();
  try {
    const vt = await input.getPrimaryVideoTrack(), sigs = [], sigCv = document.createElement('canvas');
    let view = '';
    for await (const wc of new CanvasSink(vt, { width: W, height: H, fit: 'cover', poolSize: 1 }).canvasesAtTimestamps(times)) {
      if (!wc) continue;
      used.add(wc.canvas);
      sigs.push(signature(wc.canvas, W, H, sigCv));
      if (sigs.length !== 2) continue;
      const c = document.createElement('canvas'); c.width = 480; c.height = Math.round(480 * H / W);
      c.getContext('2d').drawImage(wc.canvas, 0, 0, c.width, c.height);
      view = c.toDataURL('image/jpeg', 0.92);
    }
    const c = await vt.getColorSpace();
    return { sigs, view, note: `${await vt.getCodecParameterString()} ${c.primaries}/${c.transfer}/${c.matrix}/${c.fullRange ? 'full' : 'limited'}` };
  } finally { release(used); input.dispose(); }
}
function compare(a, b) { // 真ん中のコマだけで比べる。平均の色のずれ（赤・緑・青）と、画素ごとの差
  const s = [0, 0, 0]; let abs = 0, n = 0;
  a.forEach((x, k) => { const y = b[k]; for (let r = 45; r < 195; r++) for (let i = (r * 320 + 70) * 3, e = i + 210 * 3, c = 0; i < e; i++, c++) { const d = y[i] - x[i]; s[c % 3] += d; abs += Math.abs(d); n++; } });
  return { shift: s.map((v) => v / (n / 3)), abs: abs / n };
}

// ---------- 記録。ページが落ちても残るように、進み具合は localStorage、動画と画像は IndexedDB に置く ----------
const KEY = 'filmtsugi-speed';
const load = () => { try { const s = JSON.parse(localStorage.getItem(KEY)); return s && s.v === 3 ? s : null; } catch (_) { return null; } };
const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
let dbp = null;
const db = () => (dbp ??= new Promise((ok, no) => {
  const r = indexedDB.open(KEY, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('x');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
}));
async function store(mode, act) {
  const tx = (await db()).transaction('x', mode), r = act(tx.objectStore('x'));
  return new Promise((ok, no) => { tx.oncomplete = () => ok(r.result); tx.onerror = tx.onabort = () => no(tx.error || new Error('保存できませんでした')); });
}
const put = (k, v) => store('readwrite', (o) => o.put(v, k)), get = (k) => store('readonly', (o) => o.get(k)), wipe = () => store('readwrite', (o) => o.clear());

// ---------- 進行: 1つ測るたびにページを開き直して、使ったメモリを空けてから次へ進む ----------
// steps の状態: todo → run → ok / err / crash（run のままページが開き直されたら、途中で落ちたということ）
const WHERE = { save: '動画の読み込み', look: '下調べ' };
const methodOf = (id) => METHODS.find((m) => m.id === id);
const label = (st) => WHERE[st.id] || `${st.id} ${methodOf(st.id).name}`;
let hidden = false;
document.addEventListener('visibilitychange', () => { if (document.hidden) hidden = true; });

$('#pick').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  controls(true); $('#result').hidden = true; hidden = false;
  const state = { v: 3, name: file.name, mb: file.size / 1e6, steps: [{ id: 'save', st: 'run' }, { id: 'look', st: 'todo' }] };
  save(state); say('動画を読み込んでいます…', 0);
  try {
    await wipe(); await put('file', file);
    state.steps[0].st = 'ok'; next(state);
  } catch (err) { fail(state, state.steps[0], err); }
});
$('#resume').addEventListener('click', () => { const s = load(); if (s) next(s); });
function next(state) { state.auto = true; save(state); location.reload(); }
function controls(busy) { $('#pickbox').classList.toggle('off', busy); $('#pick').disabled = busy; $('#resume').hidden = true; }
function fail(state, step, err) {
  console.error(err); step.st = 'err'; step.err = err.message || String(err); save(state);
  if (methodOf(step.id)) next(state); else finish(state, 'エラー: ' + step.err);
}
function say(text, p) { $('#status').textContent = text; $('#bar').style.width = Math.round(p * 100) + '%'; }

async function boot() {
  const state = load();
  if (!state) return;
  const auto = state.auto; state.auto = false;
  const dead = state.steps.find((x) => x.st === 'run');
  if (dead) { dead.st = 'crash'; if (methodOf(dead.id)) for (const x of state.steps) if (x.id === dead.id && x.st === 'todo') x.st = 'skip'; }
  save(state);
  const step = state.steps.find((x) => x.st === 'todo'), at = state.steps.filter((x) => x.st !== 'todo').length / Math.max(10, state.steps.length);
  if (dead && !methodOf(dead.id)) return finish(state, `「${label(dead)}」の途中でページが落ちました。`);
  if (!step) return finish(state, state.done ? '前回の結果です。' : '計測が終わりました。');
  if (!auto) { // 落ちた直後に自動で続けると、また落ちたときにSafariがページを開けなくするので、押してもらう
    say(dead ? `「${label(dead)}」の途中でページが落ちました。記録は残っています。` : '計測の途中です。', at);
    controls(false); $('#resume').hidden = false;
    return;
  }
  controls(true);
  let lock = null; try { lock = await navigator.wakeLock.request('screen'); } catch (_) {}
  say(step.id === 'look' ? '動画を調べています…' : `計測中… ${state.steps.indexOf(step) - 1}/${state.steps.length - 2}（${label(step)}）`, at);
  await wait(800); // 開き直した直後は落ち着くまで待つ
  hidden = document.hidden; step.st = 'run'; step.at = ''; save(state);
  try {
    const file = await get('file');
    if (!file) throw new Error('動画の記録が見つかりません。もう一度選んでください');
    if (step.id === 'look') await lookStep(state, file); else await runStep(state, step, file);
  } catch (err) {
    if (!hidden) return fail(state, step, err);
  }
  try { await lock?.release(); } catch (_) {}
  if (hidden && step.id !== 'look') { // 画面を離れた回は正しくないので、測り直す
    step.st = 'todo'; save(state); controls(false); $('#resume').hidden = false;
    return say('途中で画面を離れたので、この回は測り直します。', at);
  }
  step.st = 'ok'; next(state);
}
async function lookStep(state, file) {
  const info = await inspect(file);
  if (info.rotated) throw new Error('横向きの情報が付いた動画は計測できません。別の動画を選んでください');
  state.info = info; state.steps.length = 2;
  // 熱や順番の影響が片寄らないように、行きと帰りで1回ずつ計る
  for (const m of [...METHODS, ...[...METHODS].reverse()]) {
    const ok = await canEncodeVideo(m.codec, { width: info.W, height: info.H, bitrate: QUALITY_VERY_HIGH });
    state.steps.push(ok ? { id: m.id, st: 'todo' } : { id: m.id, st: 'err', err: 'この端末では使えません' });
  }
}
async function runStep(state, step, file) {
  const { W, H } = state.info, progress = (n, s = '') => { step.at = `${n}コマ目${s && ' ' + s}`; save(state); };
  const r = await guarded(methodOf(step.id), file, state.info, progress);
  const { buffer, ...rest } = r; Object.assign(step, rest, { size: buffer.byteLength });
  if (hidden || await get('pic-' + step.id)) return;
  step.at = '色の確認'; save(state);
  const times = [0.15, 0.5, 0.85].map((k) => r.length * k);
  await put('pic-' + step.id, await pictures(new Blob([buffer]), W, H, times));
  if (!await get('pic-src')) await put('pic-src', await pictures(file, W, H, times.map((t) => state.info.first + r.head + t))); // 元の動画の同じコマ
}

// ---------- 結果 ----------
const avg = (runs, f) => runs.reduce((s, r) => s + f(r), 0) / runs.length;
async function finish(state, message) {
  controls(false); say(message, 1);
  const { info, steps } = state, lines = ['フィルム継ぎ 計測結果 v3', `動画: ${state.mb.toFixed(1)}MB` + (info ? ` ${info.W}x${info.H} ${info.codec} ${info.len.toFixed(1)}秒` : '')];
  for (const x of steps.slice(0, 2)) if (x.st !== 'ok') lines.push(`${label(x)}: ${x.st} ${x.err || ''}`);
  $('#rows').innerHTML = ''; $('#shots').innerHTML = ''; $('#verdict').textContent = '';
  const runsOf = (id) => steps.filter((x) => x.id === id && x.st === 'ok');
  const base = runsOf('A').length ? avg(runsOf('A'), (r) => r.sec) : null, origin = info && await get('pic-src').catch(() => null);
  if (origin) lines.push('元: ' + origin.note);
  let top = null;
  for (const m of info ? METHODS : []) {
    const runs = runsOf(m.id), bad = steps.find((x) => x.id === m.id && (x.st === 'crash' || x.st === 'err'));
    const why = bad && (bad.st === 'crash' ? `ページが落ちた（${bad.at || '開始直後'}）` : bad.err);
    const tr = document.createElement('tr'), cell = (s) => { const td = document.createElement('td'); td.textContent = s; tr.append(td); };
    cell(`${m.id}　${m.name}`); $('#rows').append(tr);
    if (bad) lines.push(`${m.id} ${m.name}: ${why}`);
    if (!runs.length) { cell('—'); cell('—'); cell(why || '—'); continue; }
    const sec = avg(runs, (r) => r.sec), x = base && base / sec, pic = await get('pic-' + m.id).catch(() => null);
    cell(sec.toFixed(1) + '秒'); cell(m.id === 'A' ? '基準' : x ? x.toFixed(2) + '倍' : '—'); cell((runs[0].size / 1e6).toFixed(1) + 'MB');
    if (!bad && (!top || sec < top.sec)) top = { sec, m };
    lines.push(`${m.id} ${m.name}: ${runs.map((r) => r.sec.toFixed(2)).join(' / ')}秒 ${runs[0].frames - SKIP}コマ (${avg(runs, (r) => r.fps).toFixed(1)}コマ/秒${x ? `, ${x.toFixed(2)}倍` : ''}) ${(runs[0].size / 1e6).toFixed(2)}MB`,
      `   1コマの内訳ms 調べる${avg(runs, (r) => r.ms.look).toFixed(1)} 描く${avg(runs, (r) => r.ms.draw).toFixed(1)} 渡す${avg(runs, (r) => r.ms.add).toFixed(1)}`);
    if (!pic) continue;
    let cap = `${m.id}　${m.name}`;
    if (m.id !== 'A' && runsOf('A').length) {
      const a = runsOf('A')[0].tops, b = runs[0].tops, d = a.map((v, i) => Math.abs(v - b[i]));
      lines.push(`   枠の位置 今との差 平均${(d.reduce((x, y) => x + y, 0) / d.length).toFixed(2)} 最大${Math.max(...d)}px${a.length === b.length ? '' : ' コマ数が違う ' + a.length + '/' + b.length}`);
    }
    if (origin) {
      const d = compare(origin.sigs, pic.sigs), off = Math.max(...d.shift.map(Math.abs));
      cap += off < 1.5 ? '（元の色とほぼ同じ）' : `（元の色とのずれ 最大${off.toFixed(1)}）`;
      lines.push(`   元の動画との色の差 赤緑青[${d.shift.map((v) => v.toFixed(2)).join(', ')}] 画素${d.abs.toFixed(2)}`);
    }
    lines.push('   ' + pic.note);
    const fig = document.createElement('figure'), img = new Image(), c = document.createElement('figcaption');
    img.src = pic.view; img.alt = cap; c.textContent = cap; fig.append(img, c); $('#shots').append(fig);
  }
  if (top && base) { const g = base / top.sec; $('#verdict').textContent = g < 1.1 ? '今のやり方より、はっきり速いものはありませんでした。' : `いちばん速いのは「${top.m.name}」で、今の約${g.toFixed(1)}倍の速さでした。`; }
  lines.push(navigator.userAgent);
  $('#text').value = lines.join('\n'); $('#result').hidden = false;
  state.done = true; save(state);
  await store('readwrite', (o) => o.delete('file')).catch(() => {}); // 動画の写しはもう要らないので消す
}
$('#copy').addEventListener('click', async () => {
  const t = $('#text');
  try { await navigator.clipboard.writeText(t.value); } catch (_) { t.focus(); t.select(); document.execCommand('copy'); }
  $('#copy').textContent = 'コピーしました'; setTimeout(() => { $('#copy').textContent = '結果をコピー'; }, 2000);
});
boot();
