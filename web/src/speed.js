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

const METHODS = [
  { id: 'A', name: '今のやり方', codec: 'avc', make: canvasPipe(false) },
  { id: 'B', name: '色合わせだけGPU', codec: 'avc', make: canvasPipe(true) },
  { id: 'C', name: '全部GPU', codec: 'avc', make: glPipe },
  { id: 'D', name: '全部GPU＋HEVC', codec: 'hevc', make: glPipe },
];

// ---------- 今のアプリの描き方（A）と、黒合わせで画素を読み戻さない描き方（B） ----------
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
    return {
      src,
      open: (vt) => new CanvasSink(vt, { width: W, height: H, fit: 'cover', poolSize: 2 }).canvases(),
      look(wc) { used.add(wc.canvas); return signature(wc.canvas, W, H, sigCv); },
      keep(wc) {
        const cv = pool[pi++ % pool.length];
        cv.getContext('2d').drawImage(wc.canvas, 0, 0, W, H);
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
      close: () => release([canvas, ...pool, ...used]),
    };
  };
}

// ---------- 全部GPU（C・D）: 映像をテクスチャのまま扱い、読み戻すのは調べもの用の小さな画像だけ ----------
const VS = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0), 0.0, 1.0); }`;
// 320幅の小さな画像1枚に、全体の縮小（240行）・各行の明るさ（H個）・右端の黒（768個）を並べる
const FS_LOOK = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D img; uniform ivec2 size; uniform int rows; out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy); vec2 S = vec2(size);
  if (p.y < 240) {
    vec2 cell = S / vec2(320.0, 240.0); ivec2 n = ivec2(ceil(cell / 2.0)); vec3 sum = vec3(0.0);
    for (int j = 0; j < n.y; j++) for (int i = 0; i < n.x; i++)
      sum += textureLod(img, (vec2(p) + (vec2(i, j) + 0.5) / vec2(n)) * cell / S, 0.0).rgb;
    o = vec4(sum / float(n.x * n.y), 1.0);
  } else if (p.y < 240 + rows) {
    int y = p.x + (p.y - 240) * 320;
    if (y >= size.y) { o = vec4(0.0); return; }
    int x0 = int(floor(S.x * 0.26)), x1 = int(floor(S.x * 0.83)); vec3 sum = vec3(0.0); int c = 0;
    for (int x = x0; x < x1; x += 2) { sum += textureLod(img, vec2(float(x) + 1.0, float(y) + 0.5) / S, 0.0).rgb; c++; }
    float v = dot(sum, vec3(1.0)) / 3.0 / float(c) * 255.0;            // 暗い所の細かい差を残すため、2つの値に分けて渡す
    o = vec4(floor(v) / 255.0, floor(fract(v) * 255.0 + 0.5) / 255.0, 0.0, 1.0);
  } else {
    int k = p.x + (p.y - 240 - rows) * 320; vec2 q = vec2(k % 8, k / 8);
    o = vec4(texelFetch(img, ivec2(S * vec2(0.935 + 0.05 * (q.x + 0.5) / 8.0, (q.y + 0.5) / 96.0)), 0).rgb, 1.0);
  }
}`;
const FS_DRAW = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D cur, up, down; uniform int H, topEnd, topFrom, botAt, botFrom; uniform vec3 addUp, addDown; out vec4 o;
void main() {
  ivec2 p = ivec2(int(gl_FragCoord.x), H - 1 - int(gl_FragCoord.y)); vec3 c;
  if (p.y < topEnd) c = texelFetch(up, ivec2(p.x, p.y + topFrom), 0).rgb + addUp;
  else if (p.y >= botAt) c = texelFetch(down, ivec2(p.x, p.y - botAt + botFrom), 0).rgb + addDown;
  else c = texelFetch(cur, p, 0).rgb;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
function glPipe(W, H, pitch, codec) {
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('WebGL2 が使えません');
  const program = (fs) => {
    const p = gl.createProgram();
    for (const [type, text] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('program: ' + gl.getProgramInfoLog(p));
    const at = {}; return { p, u: (n) => (at[n] ??= gl.getUniformLocation(p, n)) };
  };
  const texture = () => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  };
  const look = program(FS_LOOK), draw = program(FS_DRAW);
  gl.bindVertexArray(gl.createVertexArray());
  const rows = Math.ceil(H / 320), LH = 240 + rows + 3, buf = new Uint8Array(320 * LH * 4);
  gl.activeTexture(gl.TEXTURE0);
  const small = texture(); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 320, LH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, small, 0);
  const pool = Array.from({ length: 4 }, texture);
  const src = new VideoSampleSource({ codec, bitrate: QUALITY_VERY_HIGH });
  let pi = 0;
  const bind = (unit, t) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); };
  return {
    src,
    open: (vt) => new VideoSampleSink(vt).samples(),
    look(sample) {
      const frame = sample.toVideoFrame();
      bind(0, pool[pi % pool.length]);
      try { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame); } finally { frame.close(); sample.close(); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, 320, LH); gl.useProgram(look.p);
      gl.uniform1i(look.u('img'), 0); gl.uniform2i(look.u('size'), W, H); gl.uniform1i(look.u('rows'), rows);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, 320, LH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      const g = new Uint8Array(320 * 240 * 3);
      for (let i = 0, j = 0; j < g.length; i += 4) { g[j++] = buf[i]; g[j++] = buf[i + 1]; g[j++] = buf[i + 2]; }
      return g;
    },
    keep() {
      const profile = new Float32Array(H), at = 320 * 240 * 4, m = at + rows * 320 * 4, ch = [[], [], []];
      for (let y = 0; y < H; y++) profile[y] = buf[at + y * 4] + buf[at + y * 4 + 1] / 255;
      for (let k = 0; k < 768; k++) for (let c = 0; c < 3; c++) ch[c].push(buf[m + k * 4 + c]);
      return { cv: pool[pi++ % pool.length], profile, black: ch.map(median) };
    },
    draw(cur, up, down) {
      const h = Math.round(cur.top), a = blackShift(cur, up).map((v) => v / 255), b = blackShift(cur, down).map((v) => v / 255);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.useProgram(draw.p);
      bind(0, cur.cv); bind(1, up.cv); bind(2, down.cv);
      const I = (n, v) => gl.uniform1i(draw.u(n), v);
      I('cur', 0); I('up', 1); I('down', 2); I('H', H);
      I('topEnd', h); I('topFrom', Math.max(0, Math.round(up.top + pitch) - h));
      I('botAt', Math.round(cur.top + pitch)); I('botFrom', Math.round(down.top));
      gl.uniform3f(draw.u('addUp'), ...a); gl.uniform3f(draw.u('addDown'), ...b);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    async add(t, d) {
      const s = new VideoSample(new VideoFrame(canvas, { timestamp: Math.round(t * 1e6), duration: Math.round(d * 1e6) }), { timestamp: t, duration: d });
      try { await src.add(s); } finally { s.close(); }
    },
    close() {
      const e = gl.getError();
      gl.getExtension('WEBGL_lose_context')?.loseContext(); release([canvas]);
      if (e) throw new Error('WebGL error ' + e);
    },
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
    let prev = null, cur = null, last = null, lastSig = null, lastTop = null, converted = false, recent = [], frames = 0, t = 0;
    for await (const raw of pipe.open(clip.vt)) {
      if (alive.stop) { raw.close?.(); throw new Error('止まりました'); }
      alive.at = performance.now();
      const d = raw.duration > 0 ? raw.duration : 1 / 30;
      const t0 = performance.now(), sig = pipe.look(raw), diff = lastSig ? frameDiff(sig, lastSig) : null;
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
      last = f;
      ms.look += performance.now() - t0;
      if (prev) {
        const t1 = performance.now(); pipe.draw(cur, prev, f);
        const t2 = performance.now(); await pipe.add(t, cur.d);
        ms.draw += t2 - t1; ms.add += performance.now() - t2;
        t += cur.d; frames++;
        if (frames % 10 === 0) progress(frames);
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
    return { sec, fps: (frames - SKIP) / sec, frames, length: t, ms: Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, v / frames])), buffer: out.target.buffer };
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
    return { W, H, pitch, base, codec: vt.codec, len, rotated: await vt.getRotation() };
  } finally { clip.close(); }
}
async function pictures(buffer, W, H, times) {
  const input = new Input({ source: new BlobSource(new Blob([buffer])), formats: ALL_FORMATS }), used = new Set();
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
function compare(a, b) { // 平均の色のずれ（赤・緑・青）と、画素ごとの差
  const s = [0, 0, 0]; let abs = 0, n = 0;
  a.forEach((x, k) => { const y = b[k]; for (let i = 0; i < x.length; i++) { const d = y[i] - x[i]; s[i % 3] += d; abs += Math.abs(d); n++; } });
  return { shift: s.map((v) => v / (n / 3)), abs: abs / n };
}

// ---------- 記録。ページが落ちても残るように、進み具合は localStorage、動画と画像は IndexedDB に置く ----------
const KEY = 'filmtsugi-speed';
const load = () => { try { const s = JSON.parse(localStorage.getItem(KEY)); return s && s.v === 2 ? s : null; } catch (_) { return null; } };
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
  const state = { v: 2, name: file.name, mb: file.size / 1e6, steps: [{ id: 'save', st: 'run' }, { id: 'look', st: 'todo' }] };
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
  await put('pic-' + step.id, await pictures(buffer, W, H, [0.15, 0.5, 0.85].map((k) => r.length * k)));
}

// ---------- 結果 ----------
const avg = (runs, f) => runs.reduce((s, r) => s + f(r), 0) / runs.length;
async function finish(state, message) {
  controls(false); say(message, 1);
  const { info, steps } = state, lines = ['フィルム継ぎ 計測結果 v2', `動画: ${state.mb.toFixed(1)}MB` + (info ? ` ${info.W}x${info.H} ${info.codec} ${info.len.toFixed(1)}秒` : '')];
  for (const x of steps.slice(0, 2)) if (x.st !== 'ok') lines.push(`${label(x)}: ${x.st} ${x.err || ''}`);
  $('#rows').innerHTML = ''; $('#shots').innerHTML = ''; $('#verdict').textContent = '';
  const runsOf = (id) => steps.filter((x) => x.id === id && x.st === 'ok');
  const base = runsOf('A').length ? avg(runsOf('A'), (r) => r.sec) : null, picA = info && await get('pic-A').catch(() => null);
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
    if (picA && m.id !== 'A') {
      const d = compare(picA.sigs, pic.sigs), off = Math.max(...d.shift.map(Math.abs));
      cap += off < 1.5 ? '（色はほぼ同じ）' : `（色のずれ 最大${off.toFixed(1)}）`;
      lines.push(`   色の差 赤緑青[${d.shift.map((v) => v.toFixed(2)).join(', ')}] 画素${d.abs.toFixed(2)}`);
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
