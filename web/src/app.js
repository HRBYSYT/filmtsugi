import {
  Input, ALL_FORMATS, BlobSource, CanvasSink, EncodedPacketSink, AudioBufferSink,
  Output, Mp4OutputFormat, BufferTarget, StreamTarget, CanvasSource, AudioBufferSource,
  QUALITY_VERY_HIGH, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from 'mediabunny';
import { rawKind, rawPipe } from './raw.js';

const $ = (s) => document.querySelector(s);
const clips = []; // {id, file, name, thumb, dur}
let nextId = 1;
let resultBlob = null;
let resultUrl = null;
let resultName = 'Dehancer.mp4';

const listEl = $('#list');
const goBtn = $('#go');
const statusEl = $('#status');
const barEl = $('#bar');
const resultEl = $('#result');

function setStatus(msg, p) {
  statusEl.textContent = msg;
  if (p != null) barEl.style.width = Math.round(p * 100) + '%';
}

// ---------- クリップの追加・並べ替え ----------
// 選んだ動画はまず全部一覧に並べ、1本ずつ順番に読み込む。途中で追加したら、列の後ろにつなぐ
const queue = [];
let reading = false, total = 0, done = 0, failed = 0;
async function addFiles(files) {
  for (const file of files) {
    const c = { id: nextId++, file, name: file.name, thumb: null, dur: null, err: null };
    clips.push(c);
    queue.push(c);
  }
  total += files.length;
  render();
  if (reading) { showLoading(); return; }
  reading = true;
  while (queue.length) {
    showLoading();
    const c = queue.shift();
    if (clips.includes(c)) { // 待っている間に削除された動画は飛ばす
      await readClip(c);
      if (c.err) failed++;
      renderRow(c);
    }
    done++;
  }
  reading = false;
  const bad = failed ? `${failed}本は読めませんでした。一覧から削除してください。` : '';
  toast(bad || `${total}本の取り込みが終わりました`, { bar: 1 });
  total = done = failed = 0;
  toastTimer = setTimeout(waiting ? showWaiting : hideToast, bad ? 8000 : 2500); // 次に選んだ分をまだ待っていれば、待ちの表示に戻す
}
async function readClip(c) {
  const { file } = c;
  try {
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Error('映像トラックがありません');
    if (!(await vt.canDecode())) throw new Error('この端末では読めない形式です');
    const dur = await vt.computeDuration();
    const shot = await shotDate(input, file);
    c.shot = shot.day; c.clock = shot.clock; c.at = shot.at;
    const sink = new CanvasSink(vt, { width: 240 });
    const w = await sink.getCanvas(await vt.getFirstTimestamp());
    c.thumb = await toDataURL(w.canvas);
    c.dur = dur;
    input.dispose();
  } catch (e) {
    c.err = e.message || String(e);
  }
}

// ---------- 取り込み中の表示（画面の下に出しっぱなしにする） ----------
let toastTimer = 0;
function toast(text, { spin = false, bar = null, sub = '', close = false } = {}) {
  clearTimeout(toastTimer);
  $('#toast').hidden = false;
  $('#toasttext').textContent = text;
  $('#toastsub').textContent = sub;
  $('#spin').hidden = !spin;
  $('#toastclose').hidden = !close;
  $('#toastbar').hidden = bar == null;
  $('#toastbar i').style.width = Math.round((bar || 0) * 100) + '%';
}
function hideToast() { clearTimeout(toastTimer); $('#toast').hidden = true; }
function showLoading() { toast(`読み込んでいます… ${Math.min(done + 1, total)} / ${total}本`, { spin: true, bar: done / total }); }

// 写真を選び終えてから動画が届くまでは、iPhoneが変換していて、アプリには何も知らされない。
// 選ぶ画面を開いた時点で案内を出しておくと、画面が閉じたときに見える
let waiting = false;
function showWaiting() {
  toast('動画が届くのを待っています…', { spin: true, close: true, sub: 'iPhoneが動画を準備しています。本数が多いと数分かかることがあります。この画面のままお待ちください。' });
}
function stopWaiting() {
  waiting = false;
  if (!reading) hideToast();
}
$('#pick').addEventListener('click', () => { waiting = true; if (!reading) showWaiting(); });
$('#pick').addEventListener('cancel', stopWaiting);
$('#toastclose').addEventListener('click', stopWaiting);

// ---------- 撮影日時 ----------
// 返すもの: day 撮影日 / clock 撮影時刻（表示用） / at 並べ替え用の時刻（ミリ秒。はっきりしないときは null）
// 1) 動画の中の撮影日時（撮った場所の時刻のまま） 2) ファイル名の dehancer-<ミリ秒>
// 3) 動画の作成日時 4) ファイルの更新日時 の順に探す
async function shotDate(input, file) {
  const two = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  const hm = (d) => `${d.getHours()}:${two(d.getMinutes())}`;
  let tags = {};
  try { tags = await input.getMetadataTags(); } catch (e) { /* 読めなければ次へ */ }
  // ファイル名の時刻は撮り始めた時刻。動画の中の撮影日時は保存し終えた時刻で十数秒遅いので、あればファイル名の方を使う
  const fm = file.name.match(/(\d{13})/), named = fm ? new Date(+fm[1]) : null;
  const byName = named && named.getFullYear() > 2000 && named.getFullYear() < 2100 ? named : null;
  const cd = tags.raw && tags.raw['com.apple.quicktime.creationdate'];
  const m = typeof cd === 'string' && cd.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}):\d{2}(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?/);
  if (m) {
    const zone = m[4] && m[4].replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
    const inside = zone ? Date.parse(m[0].slice(0, -m[4].length) + zone) : NaN;
    if (isNaN(inside)) return { day: m[1], clock: m[2] ? `${+m[2]}:${m[3]}` : null, at: byName ? +byName : null };
    // 表示も並べ替えと同じ時刻にそろえる（撮った場所の時刻のまま）
    const at = byName ? +byName : inside, there = new Date(at + (Date.parse(m[0].slice(0, 19) + 'Z') - inside)).toISOString();
    return { day: there.slice(0, 10), clock: `${+there.slice(11, 13)}:${there.slice(14, 16)}`, at };
  }
  if (byName) return { day: ymd(byName), clock: hm(byName), at: +byName };
  const made = tags.date instanceof Date && !isNaN(tags.date) && tags.date.getFullYear() > 1971 ? tags.date : null;
  if (made) {
    // 写真アプリから選ぶと、作成日時が「今変換した時刻」になることがある。取り込む直前の時刻なら信用しない
    const fresh = Math.abs(Date.now() - made) < 3600e3;
    return { day: ymd(made), clock: fresh ? null : hm(made), at: fresh ? null : +made };
  }
  return { day: file.lastModified ? ymd(new Date(file.lastModified)) : null, clock: null, at: null };
}

// 撮影日時の古い順に並べる。日時がはっきりしない動画は、今の順番のまま最後に置く
$('#sort').addEventListener('click', () => {
  if (drag) return;
  const known = clips.filter((c) => c.at != null).sort((a, b) => a.at - b.at), rest = clips.filter((c) => c.at == null);
  const order = [...known, ...rest], same = order.every((c, i) => c === clips[i]);
  clips.splice(0, clips.length, ...order);
  render();
  $('#sortnote').textContent = (!known.length ? '撮影日時の分かる動画がないので、並べ替えていません。'
    : (same ? 'もう撮影日時の順に並んでいます。' : '撮影日時の古い順に並べました。') + (rest.length ? `日時がはっきりしない${rest.length}本は最後に置きました。` : ''));
});

// いちばん多い撮影日（同数なら早い日）→ Dehancer_YYMMDD
function outputName(list) {
  const count = {};
  for (const c of list) if (c.shot) count[c.shot] = (count[c.shot] || 0) + 1;
  const days = Object.keys(count).sort((a, b) => count[b] - count[a] || (a < b ? -1 : 1));
  const d = days[0];
  if (!d) return 'Dehancer.mp4';
  return 'Dehancer_' + d.slice(2, 4) + d.slice(5, 7) + d.slice(8, 10) + '.mp4';
}

async function toDataURL(cv) {
  if (cv.convertToBlob) {
    const b = await cv.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
    return URL.createObjectURL(b);
  }
  return cv.toDataURL('image/jpeg', 0.7);
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

const rowHtml = (c, i) => `
    <li data-id="${c.id}">
      <span class="num">${i + 1}</span>
      <span class="thumb" data-grip>${c.thumb ? `<img src="${c.thumb}" alt="">` : ''}</span>
      <span class="meta">
        <span class="name">${esc(c.name)}</span>
        <span class="sub">${c.err ? '<b class="err">' + esc(c.err) + '</b>' : c.dur != null ? c.dur.toFixed(1) + ' 秒' + (c.shot ? ' ・ ' + c.shot.replace(/-/g, '/') + (c.clock ? ' ' + c.clock : '') + ' 撮影' : '') : '読み込み中…'}</span>
      </span>
      <span class="btns">
        <button class="ic" data-act="del" aria-label="削除">×</button>
        <span class="ic grip" data-grip aria-hidden="true">≡</span>
      </span>
    </li>`;
// 1行だけ描き直す（本数が多いときに、1本読むたびに全部を作り直さない）
function renderRow(c) {
  if (drag) return; // 指を離したときに全部描き直す
  const i = clips.indexOf(c);
  if (i >= 0) listEl.children[i].outerHTML = rowHtml(c, i);
  renderButtons();
}
function render() {
  if (drag) return; // 並べ替えの途中で一覧を作り直すと掴んだ行が消える。指を離したときに描き直す
  listEl.innerHTML = clips.map(rowHtml).join('');
  $('#sortnote').textContent = '';
  renderButtons();
}
function renderButtons() {
  $('#empty').hidden = clips.length > 0;
  $('#sort').hidden = clips.length < 2;
  $('#sort').disabled = clips.some((c) => !c.err && c.dur == null); // 読み込みが終わってから
  const single = clips.length === 1;
  const shiftOn = $('#shift').checked;
  // 1本だけのときは「1コマずらし」だけをする
  goBtn.textContent = single ? '1コマずらす' : '繋げる';
  goBtn.disabled = running || clips.length === 0 || (single && !shiftOn) || clips.some((c) => c.err || c.dur == null);
  $('#singlehint').hidden = !(single && !shiftOn);
}

listEl.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || drag) return;
  const id = +b.closest('li').dataset.id;
  const i = clips.findIndex((c) => c.id === id);
  const act = b.dataset.act;
  if (act === 'del') clips.splice(i, 1);
  render();
});


// ---------- ドラッグで並べ替え（指でもマウスでも） ----------
let drag = null;
listEl.addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('[data-grip]');
  if (!grip || drag) return;
  const li = grip.closest('li');
  const items = [...listEl.children];
  const from = items.indexOf(li);
  const rects = items.map((el) => el.getBoundingClientRect());
  e.preventDefault();
  li.setPointerCapture(e.pointerId);
  li.classList.add('dragging');
  drag = { li, items, from, to: from, rects, y0: e.clientY, y: e.clientY, scroll0: scrollY, rest: 0, time: 0, id: e.pointerId };
  requestAnimationFrame(autoScroll);
});
listEl.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  drag.y = e.clientY;
  moveDrag();
});
function moveDrag() {
  const { li, items, from, rects } = drag;
  const dy = drag.y - drag.y0 + (scrollY - drag.scroll0); // 画面がスクロールした分も足す
  li.style.transform = `translateY(${dy}px)`;
  // 掴んだ行の中心がどこにあるかで、行き先を決める
  const mid = rects[from].top + rects[from].height / 2 + dy;
  let to = 0;
  for (let k = 0; k < rects.length; k++) {
    if (k !== from && mid > rects[k].top + rects[k].height / 2) to++;
  }
  if (to === drag.to) return;
  drag.to = to;
  const step = rects[from].height + 8;
  items.forEach((el, k) => {
    if (k === from) return;
    let shift = 0;
    if (from < to && k > from && k <= to) shift = -step;
    if (from > to && k < from && k >= to) shift = step;
    el.style.transform = shift ? `translateY(${shift}px)` : '';
  });
}
// 画面の上か下の端に近づけると、そちらへ自動でスクロールする（端に近いほど速い）
const EDGE = 90, SCROLL_SPEED = 1800; // px, px/秒
function autoScroll(now) {
  if (!drag) return;
  const dt = drag.time ? Math.min(50, now - drag.time) / 1000 : 0;
  drag.time = now;
  const list = listEl.getBoundingClientRect(), bottom = innerHeight - EDGE;
  let push = 0; // -1〜1
  if (drag.y < EDGE && list.top < EDGE) push = Math.max(-1, (drag.y - EDGE) / EDGE);
  else if (drag.y > bottom && list.bottom > bottom) push = Math.min(1, (drag.y - bottom) / EDGE);
  drag.rest = push ? drag.rest + push * SCROLL_SPEED * dt : 0;
  const px = Math.trunc(drag.rest);
  if (px) {
    drag.rest -= px;
    scrollBy(0, px);
    moveDrag();
  }
  requestAnimationFrame(autoScroll);
}
function endDrag(e) {
  if (!drag || e.pointerId !== drag.id) return;
  const { from, to } = drag;
  drag = null;
  if (from !== to) {
    const [c] = clips.splice(from, 1);
    clips.splice(to, 0, c);
  }
  render();
}
listEl.addEventListener('pointerup', endDrag);
listEl.addEventListener('pointercancel', endDrag);

$('#shift').addEventListener('change', render);

$('#pick').addEventListener('change', (e) => {
  waiting = false;
  addFiles([...e.target.files]);
  e.target.value = '';
});

// ---------- フィルムの形を調べる ----------
// コマとコマの間の黒い横帯（隙間）を探し、その中心のyを返す
// 縮めた画像（中央の帯だけ）の各行の明るさから、黒い隙間の中心を探す
function findGaps(ctx, rowW, h) {
  const data = ctx.getImageData(0, 0, rowW, h).data;
  const gaps = [];
  let start = -1;
  const minRun = Math.max(6, Math.round(h * 0.01));
  for (let y = 0; y <= h; y++) {
    let dark = false;
    if (y < h) {
      let sum = 0;
      for (let x = 0; x < rowW; x++) {
        const k = (y * rowW + x) * 4;
        sum += data[k] + data[k + 1] + data[k + 2];
      }
      dark = sum / rowW / 3 < 25;
    }
    if (dark && start < 0) start = y;
    else if (!dark && start >= 0) {
      if (y - start >= minRun) gaps.push((start + y - 1) / 2);
      start = -1;
    }
  }
  return gaps;
}

// 隙間を探すときは、横を細く縮めた画像で調べる（毎フレームやるので軽くする）
function rowProfile(cv, W, H, scratch) {
  const sw = 64;
  if (scratch.width !== sw || scratch.height !== H) { scratch.width = sw; scratch.height = H; }
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  const x0 = Math.floor(W * 0.26), x1 = Math.floor(W * 0.83);
  ctx.drawImage(cv, x0, 0, x1 - x0, H, 0, 0, sw, H);
  const d = ctx.getImageData(0, 0, sw, H).data;
  const m = new Float32Array(H);
  for (let y = 0; y < H; y++) {
    let sum = 0;
    for (let x = 0; x < sw; x++) { const k = (y * sw + x) * 4; sum += d[k] + d[k + 1] + d[k + 2]; }
    m[y] = sum / sw / 3;
  }
  return m;
}

// 明るい場面用: 黒い帯を探して、上下2本の隙間がはっきり見つかったときだけ使う
function analyze(cv, W, H, scratch) {
  const sw = 64;
  rowProfile(cv, W, H, scratch);
  const g = findGaps(scratch.getContext('2d', { willReadFrequently: true }), sw, H);
  const top = g.filter((y) => y < H / 2).pop();
  const bottom = g.find((y) => y > H / 2);
  return { top, bottom };
}

// 暗い場面でも追える方法:
// 隙間の太さとコマ間隔は一定なので、前のコマの位置の近くで
// 「上下2本の隙間の境目が一番くっきりする位置」を探す。明るさは対数で見る（暗くても境目が分かる）
function gapScores(m, H, pitch, lo, hi) {
  const hw = pitch * 0.0445 / 2;
  const L = new Float32Array(H);
  const sorted = Float32Array.from(m).sort();
  const black = sorted[Math.floor(H * 0.01)];
  for (let y = 0; y < H; y++) L[y] = Math.log1p(Math.max(0, m[y] - black));
  const out = [];
  for (let y0 = Math.round(lo); y0 <= Math.round(hi); y0++) {
    if (y0 - hw - 4 < 0 || y0 + pitch + hw + 4 >= H) continue;
    let sc = 0;
    for (const c of [y0, y0 + pitch]) {
      const e1 = Math.round(c - hw), e2 = Math.round(c + hw);
      sc += Math.max(0, L[e1 - 3] - L[e1 + 2]) + Math.max(0, L[e2 + 3] - L[e2 - 2]);
      let inside = 0;
      for (let y = e1 + 2; y < e2 - 1; y++) inside += L[y];
      sc -= 0.3 * inside / Math.max(1, e2 - e1 - 3);
    }
    out.push([y0, sc]);
  }
  return { out, hw };
}
// 画面全体から一番それらしい位置（動画ごとの基準位置を決めるとき）
function bestGap(m, H, pitch) {
  const { out } = gapScores(m, H, pitch, 0, H);
  let best = [null, -Infinity];
  for (const r of out) if (r[1] > best[1]) best = r;
  return best;
}
// 前のコマの位置の近くで探す。暗くて決め手がないときは、前の位置と基準位置に寄せる
function trackTop(m, H, pitch, base, prev) {
  const d = Math.max(4, Math.round(H * 0.015));
  const { out, hw } = gapScores(m, H, pitch, prev - d, prev + d);
  let best = -Infinity, bestY = prev;
  for (const [y0, sc0] of out) {
    const sc = sc0 - 1.5 * Math.abs(y0 - prev) / hw - 0.3 * Math.abs(y0 - base) / hw;
    if (sc > best) { best = sc; bestY = y0; }
  }
  return bestY;
}

// ---------- 繋ぐ ----------
goBtn.addEventListener('click', run);

let running = false;
async function run() {
  if (running) return;
  running = true;
  goBtn.disabled = true;
  resultEl.hidden = true;
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultBlob = null;
  $('#video').removeAttribute('src');
  wentBackground = false;
  $('#keepopen').hidden = false;
  await keepAwake(true);
  const cleanup = []; // 書き出しのために開いたもの。終わっても失敗しても、必ず閉じる
  try {
    await stitch($('#swap').checked, $('#shift').checked, $('#hevc').checked ? 'hevc' : 'avc', cleanup);
  } catch (e) {
    console.error(e);
    setStatus(wentBackground
      ? '途中でアプリを離れたため止まりました。書き出しが終わるまで、この画面を開いたままにしてください。'
      : 'エラー: ' + (e.message || e), 0);
  }
  for (const close of cleanup.reverse()) {
    // 閉じる処理が返ってこなくても、ボタンが押せないままにならないように待つ時間を区切る
    try { await Promise.race([close(), new Promise((r) => setTimeout(r, 3000))]); } catch (e) { console.warn(e); }
  }
  $('#keepopen').hidden = true;
  await keepAwake(false);
  running = false;
  render();
  showCacheSize();
}

// ---------- 書き出し中は画面を消さない ----------
let wakeLock = null, working = false, wentBackground = false;
async function keepAwake(on) {
  working = on;
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) { /* 使えない端末では何もしない */ }
}
document.addEventListener('visibilitychange', () => {
  if (!working) return;
  if (document.hidden) wentBackground = true;
  else keepAwake(true);
});

// ---------- 書き出し先: 端末のストレージ（OPFS）に少しずつ書く ----------
// メモリに全部ためると、長い動画でSafariが落ちるため
const WRITER_SRC = `
let h;
onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.t === 'open') {
      const root = await navigator.storage.getDirectory();
      try { await root.removeEntry(m.name); } catch (_) {}
      const fh = await root.getFileHandle(m.name, { create: true });
      h = await fh.createSyncAccessHandle();
      h.truncate(0);
    } else if (m.t === 'write') {
      h.write(m.data, { at: m.pos });
    } else if (m.t === 'close') {
      h.flush(); h.close(); h = null;
    }
    postMessage({ id: m.id });
  } catch (err) {
    postMessage({ id: m.id, err: String(err && err.message || err) });
  }
};`;

// 方法1: Worker から同期書き込み（Safari 16 以降）
// 方法2: メインスレッドから createWritable（使える端末のみ）
// どちらも駄目ならメモリにためる（長い動画は落ちる可能性あり）
const TMP = 'filmtsugi-out.mp4';
// 失敗した書き出しの残りを消す。閉じた直後はまだファイルが掴まれていることがあるので、少し待ちながら試す
async function removeTmp() {
  const root = await navigator.storage.getDirectory();
  for (let i = 0; i < 20; i++) {
    try { await root.removeEntry(TMP); return; } catch (e) {
      if (e.name === 'NotFoundError') return;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
async function openDiskWriter() {
  if (!navigator.storage || !navigator.storage.getDirectory) return null;
  const fileOf = async () => (await (await navigator.storage.getDirectory()).getFileHandle(TMP)).getFile();
  const target = (writable) => new StreamTarget(writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
  if (typeof Worker !== 'undefined') {
    let w = null;
    try {
      const url = URL.createObjectURL(new Blob([WRITER_SRC], { type: 'text/javascript' }));
      w = new Worker(url);
      URL.revokeObjectURL(url);
      let seq = 0;
      const waits = new Map();
      w.onmessage = (e) => {
        const p = waits.get(e.data.id);
        waits.delete(e.data.id);
        if (p) e.data.err ? p.reject(new Error(e.data.err)) : p.resolve();
      };
      w.onerror = (e) => { for (const p of waits.values()) p.reject(new Error(e.message || 'worker error')); waits.clear(); };
      const call = (msg, transfer) => new Promise((resolve, reject) => {
        const id = ++seq;
        waits.set(id, { resolve, reject });
        w.postMessage({ ...msg, id }, transfer || []);
      });
      await call({ t: 'open', name: TMP });
      return {
        mode: 'storage',
        target: target(new WritableStream({
          write(chunk) {
            const copy = chunk.data.slice();
            return call({ t: 'write', data: copy, pos: chunk.position }, [copy.buffer]);
          },
        })),
        async finish() { await call({ t: 'close' }); w.terminate(); return fileOf(); },
        async abort() { w.terminate(); await removeTmp(); },
      };
    } catch (e) {
      console.warn('worker writer failed', e);
      if (w) w.terminate();
    }
  }
  try {
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry(TMP); } catch (_) {}
    const fh = await root.getFileHandle(TMP, { create: true });
    const ws = await fh.createWritable();
    return {
      mode: 'storage2',
      target: target(new WritableStream({
        write(chunk) { return ws.write({ type: 'write', position: chunk.position, data: chunk.data }); },
      })),
      async finish() { await ws.close(); return fileOf(); },
      async abort() { await ws.abort(); await removeTmp(); },
    };
  } catch (e) {
    console.warn('createWritable failed', e);
  }
  return null;
}

// ---------- 動画を開く ----------
// 使うときだけ開いて、終わったらすぐ閉じる。全部開いたままにすると、本数に比例してメモリを使う
async function openClip(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    return { vt: await input.getPrimaryVideoTrack(), at: await input.getPrimaryAudioTrack(), close: () => input.dispose() };
  } catch (e) {
    input.dispose();
    throw e;
  }
}

// 大きいキャンバスは、自動で片付くのを待つとメモリにたまりやすい。使い終わったらすぐ空にする
function release(canvases) {
  for (const c of canvases) c.width = c.height = 0;
}

// ---------- 音声: 映像の進みに合わせて少しずつ取り出す ----------
const R = 48000;
// 44.1kHz などの音を 48kHz に変換する。前後の音からなめらかに補間し、かたまりの境目でも途切れない
// （近くの音をそのまま使うだけだと、ザラザラした雑音が混ざる）
const TAPS = 16, PHASES = 512; // 片側に見るサンプル数、サンプルの間を何段階に分けるか
class Resampler {
  constructor(rate, at) {
    this.rate = rate;
    this.at = at;                    // 最初の音の時刻（秒）
    this.count = 0;                  // これまでに受け取ったサンプル数
    this.out = Math.round(at * R);   // 次に出す音の位置（48kHz で数えたサンプル番号）
    this.pos = TAPS;                 // 次に読む位置（buf の中。端数あり）
    this.buf = [new Float32Array(TAPS), new Float32Array(TAPS)];
    const cut = Math.min(1, R / rate) * 0.97;
    this.table = Array.from({ length: PHASES + 1 }, (_, p) => {
      const w = new Float32Array(TAPS * 2);
      let sum = 0;
      for (let k = 0; k < w.length; k++) {
        const x = k - TAPS + 1 - p / PHASES, u = x / TAPS, y = Math.PI * x * cut;
        const win = Math.abs(u) < 1 ? 0.42 + 0.5 * Math.cos(Math.PI * u) + 0.08 * Math.cos(2 * Math.PI * u) : 0;
        w[k] = (y === 0 ? 1 : Math.sin(y) / y) * win;
        sum += w[k];
      }
      return w.map((v) => v / sum);
    });
  }
  // 前のかたまりの続きか（形式が変わったり、時刻が飛んだりしていないか）
  continues(rate, at) {
    return rate === this.rate && Math.abs(at - (this.at + this.count / this.rate)) < 0.005;
  }
  push(l, r) {
    const join = (a, b) => { const c = new Float32Array(a.length + b.length); c.set(a); c.set(b, a.length); return c; };
    const mono = l === r, step = this.rate / R;
    const a = join(this.buf[0], l), b = mono ? a : join(this.buf[1], r);
    const n = Math.max(0, Math.floor((a.length - TAPS - 1 - this.pos) / step) + 1);
    const L = new Float32Array(n), Rr = mono ? L : new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = this.pos + i * step, x0 = Math.floor(x), w = this.table[Math.round((x - x0) * PHASES)];
      let sl = 0, sr = 0;
      for (let k = 0, j = x0 - TAPS + 1; k < w.length; k++, j++) { sl += a[j] * w[k]; if (!mono) sr += b[j] * w[k]; }
      L[i] = sl;
      if (!mono) Rr[i] = sr;
    }
    const start = this.out, keep = Math.max(0, Math.floor(this.pos + n * step) - TAPS);
    this.pos += n * step - keep;
    this.buf = [a.slice(keep), b.slice(keep)];
    this.count += l.length;
    this.out += n;
    return [L, Rr, start];
  }
}
class AudioFeeder {
  constructor(inputs) {
    this.inputs = inputs;
    this.lens = inputs.map((it) => Math.max(1, Math.round(it.len * R))); // クリップごとのサンプル数
    this.ci = -1;
    this.clip = null;
    this.next();
  }
  next() {
    this.close();
    this.ci++;
    this.pos = 0;
    this.q = []; this.qi = 0; this.qoff = 0; // 取り出し待ちの音
    this.iter = null; this.started = false; this.rs = null;
    this.srcPos = 0; // このクリップで取り出した元の音の位置（出力サンプル単位）
  }
  async start() {
    this.started = true;
    const it = this.inputs[this.ci];
    if (!it || !it.audioOK) return;
    this.clip = await openClip(it.file);
    this.iter = new AudioBufferSink(this.clip.at).buffers();
  }
  close() {
    if (this.clip) this.clip.close();
    this.clip = null;
  }
  // 次のデコード済みの音を、出力の速さ（48kHz・2ch）に揃えて q に積む
  async refill() {
    if (!this.started) await this.start();
    if (!this.iter) return false;
    const r = await this.iter.next();
    if (r.done) { this.iter = null; return false; }
    const src = r.value.buffer, at = r.value.timestamp - this.inputs[this.ci].first;
    let L = src.getChannelData(0), Rr = src.numberOfChannels > 1 ? src.getChannelData(1) : L;
    let start = Math.round(at * R);
    if (src.sampleRate !== R) {
      if (!this.rs || !this.rs.continues(src.sampleRate, at)) this.rs = new Resampler(src.sampleRate, at);
      [L, Rr, start] = this.rs.push(L, Rr);
    }
    const n = L.length;
    // 時刻の丸めで1サンプルだけずれることがある。ごく小さい差は続きとみなす（すき間を作るとプチッと鳴る）
    if (Math.abs(start - this.srcPos) <= 48) start = this.srcPos;
    // 先頭のすき間は無音で埋める、重なりは捨てる
    if (start > this.srcPos) { const g = start - this.srcPos; this.q.push([new Float32Array(g), new Float32Array(g)]); this.srcPos += g; }
    const skip = Math.max(0, this.srcPos - start);
    if (skip < n) { this.q.push([L.subarray(skip), Rr.subarray(skip)]); this.srcPos += n - skip; }
    return true;
  }
  // n サンプル分を返す（クリップをまたいでも続ける）
  async pull(n) {
    const out = [new Float32Array(n), new Float32Array(n)];
    let o = 0;
    while (o < n && this.ci < this.inputs.length) {
      const len = this.lens[this.ci];
      if (this.pos >= len) { this.next(); continue; }
      if (this.qi >= this.q.length) {
        if (!(await this.refill())) {
          // 音が足りない分は無音
          const m = Math.min(n - o, len - this.pos);
          o += m; this.pos += m;
          continue;
        }
        continue;
      }
      const [a, b] = this.q[this.qi];
      const m = Math.min(n - o, len - this.pos, a.length - this.qoff);
      for (let k = 0; k < m; k++) {
        // 繋ぎ目のプチッという音を防ぐ短いフェード
        const p = this.pos + k;
        const g = Math.min(1, p / 480, (len - 1 - p) / 480);
        out[0][o + k] = a[this.qoff + k] * g;
        out[1][o + k] = b[this.qoff + k] * g;
      }
      o += m; this.pos += m; this.qoff += m;
      if (this.qoff >= a.length) { this.qi++; this.qoff = 0; if (this.qi > 64) { this.q = this.q.slice(this.qi); this.qi = 0; } }
    }
    return out;
  }
}

// ---------- 下調べ: 動画から12コマほど拾って、黒い隙間の位置を調べる ----------
const SAMPLES = 12;
const stdPitch = (H) => H * 1104 / 1440; // コマの間隔（Dehancer の形式）
async function survey(vt, first, len, W, H, scratch) {
  const sink = new CanvasSink(vt, { width: W, height: H, fit: 'cover', poolSize: 2 }), used = new Set();
  const look = async (times) => {
    const profiles = [], pitches = [];
    for await (const wc of sink.canvasesAtTimestamps(times)) {
      if (!wc) continue;
      used.add(wc.canvas);
      const a = analyze(wc.canvas, W, H, scratch);
      if (a.top != null && a.bottom != null && a.bottom - a.top > H * 0.5 && a.bottom - a.top < H) pitches.push(a.bottom - a.top);
      profiles.push(rowProfile(wc.canvas, W, H, scratch));
    }
    return { profiles, pitches };
  };
  try {
    // まずは、すぐ取り出せるコマだけで調べる
    const quick = await look(await quickTimes(vt, first, len));
    if (isClear(quick.profiles, H)) return quick;
    // 暗いなどで位置がはっきりしないときは、動画全体からまんべんなく拾って調べ直す
    return await look(Array.from({ length: SAMPLES }, (_, k) => first + len * k / SAMPLES));
  } finally {
    release(used);
  }
}
// すぐ取り出せるコマの時刻。動画の途中のコマは、手前のキーフレームから順に読まないと取り出せないので、
// キーフレームとその直後だけを選ぶ
async function quickTimes(vt, first, len) {
  const packets = new EncodedPacketSink(vt), opt = { metadataOnly: true }, keys = [];
  for (let k = await packets.getFirstKeyPacket(opt); k; k = await packets.getNextKeyPacket(k, opt)) keys.push(k);
  const n = Math.min(SAMPLES, keys.length), per = Math.ceil(SAMPLES / n), times = [];
  for (let i = 0; i < n; i++) {
    const k = keys[Math.floor(i * keys.length / n)], d = k.duration || 1 / 18;
    for (let j = 0; j < per; j++) times.push(k.timestamp + (j + 0.5) * d);
  }
  return [...new Set(times)].filter((t) => t >= first && t < first + len).sort((x, y) => x - y);
}
// 隙間の位置がはっきり決まったか。本番の判定より厳しくして、少しでも怪しければ調べ直す
function isClear(profiles, H) {
  const pitch = Math.round(stdPitch(H)), sums = new Float32Array(H), ys = [];
  for (const m of profiles) {
    let best = [null, -Infinity];
    for (const r of gapScores(m, H, pitch, 0, H).out) { sums[r[0]] += r[1]; if (r[1] > best[1]) best = r; }
    if (best[0] != null) ys.push(best[0]);
  }
  if (ys.length < SAMPLES / 2) return false;
  let base = 0, score = -Infinity;
  for (let y = 0; y < H; y++) if (sums[y] !== 0 && sums[y] > score) { score = sums[y]; base = y; }
  ys.sort((x, y) => x - y);
  return score / profiles.length > 1.5                                              // 境目がくっきりしている
    && ys[Math.floor(ys.length * 0.9)] - ys[Math.floor(ys.length * 0.1)] < H * 0.02 // どのコマでも同じ位置
    && Math.abs(base - (H - pitch) / 2) < H * 0.015;                                // コマが画面の真ん中にある
}

async function stitch(swap, shift, wanted, cleanup) {
  setStatus('準備中…', 0);
  const list = clips.slice(); // 書き出し中に一覧を変えても影響しないように、今の並びを写しておく
  const inputs = []; // { file, first: 最初の時刻, len: 長さ, audio: 音があるか, audioOK: その音を読めるか }
  let W = 0, H = 0;
  const scratch = document.createElement('canvas');

  // コマの間隔は決まっている。隙間がはっきり見えるコマがあれば、それで確かめる
  const med = (arr) => { const v = [...arr].sort((x, y) => x - y); return v[v.length >> 1]; };
  const pitches = [];
  const samples = []; // [クリップ番号, 行の明るさ]
  let kind; // 画像に変えずに直接つなげる形式。全部の動画で同じときだけ使う
  for (let ci = 0; ci < list.length; ci++) {
    const clip = await openClip(list[ci].file);
    try {
      const { vt, at } = clip;
      const first = await vt.getFirstTimestamp(), len = await vt.computeDuration() - first;
      inputs.push({ file: list[ci].file, first, len, audio: !!at, audioOK: at ? await at.canDecode() : false });
      if (ci === 0) { W = vt.displayWidth; H = vt.displayHeight; }
      if (ci === 0 || kind) {
        const k = await rawKind(vt, first).catch((e) => { console.warn(e); return null; });
        kind = ci === 0 || k === kind ? k : null;
      }
      const r = await survey(vt, first, len, W, H, scratch);
      pitches.push(...r.pitches);
      for (const m of r.profiles) samples.push([ci, m]);
    } finally {
      clip.close();
    }
    setStatus(`下調べ中… ${ci + 1}/${list.length}`, 0);
  }
  const std = stdPitch(H);
  const measured = pitches.length >= 3 ? med(pitches) : null;
  const pitch = measured && Math.abs(measured - std) < std * 0.03 ? Math.round(measured) : Math.round(std);
  // 動画ごとの隙間の基準位置（動画によって少し違う）。
  // 暗いコマ1枚では決め手が弱いので、拾ったコマの点数を足し合わせてから一番それらしい位置を選ぶ
  const sums = inputs.map(() => new Float32Array(H)), counts = inputs.map(() => 0);
  const ys = [], scores = [];
  for (const [ci, m] of samples) {
    const { out } = gapScores(m, H, pitch, 0, H);
    let best = [null, -Infinity];
    for (const [y, sc] of out) { sums[ci][y] += sc; if (sc > best[1]) best = [y, sc]; }
    counts[ci]++;
    if (best[0] != null) ys.push(best[0]);
  }
  const bases = sums.map((arr, ci) => {
    let by = null, bs = -Infinity;
    for (let y = 0; y < H; y++) if (counts[ci] && arr[y] !== 0 && arr[y] > bs) { bs = arr[y]; by = y; }
    if (by != null) scores.push(bs / counts[ci]);
    return by;
  });
  // フィルムの動画かどうか: 境目がくっきりしていて、1コマずつの答えも大体そろっていること
  ys.sort((x, y) => x - y);
  const spread = ys.length >= 4 ? ys[Math.floor(ys.length * 0.75)] - ys[Math.floor(ys.length * 0.25)] : H;
  const filmOK = scores.length > 0 && med(scores) > 1.0 && spread < H * 0.03 && bases.some((v) => v != null);
  const anyBase = bases.find((v) => v != null);
  for (let ci = 0; ci < bases.length; ci++) if (bases[ci] == null) bases[ci] = anyBase;
  const doShift = shift && filmOK;

  // 出力の準備（できれば端末のストレージに直接書く）
  resultName = outputName(list);
  const vcodec = await getFirstEncodableVideoCodec([wanted], { width: W, height: H });
  if (!vcodec) throw new Error(`この端末では、この大きさの動画を${wanted === 'hevc' ? 'HEVC' : 'H.264'}で書き出せません。もう一方の形式を選んでください`);
  const disk = await openDiskWriter();
  let finished = false;
  if (disk) cleanup.push(() => finished || disk.abort());
  const where = disk ? '' : '（メモリで処理中：長い動画は落ちることがあります）';
  const out = new Output({
    format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }),
    target: disk ? disk.target : new BufferTarget(),
  });
  cleanup.push(() => finished || out.cancel());
  // 書き出し本体。直接つなげない動画（大きさや向きが違うものが混ざっているなど）は、キャンバスに描いてつなぐ
  const pipe = kind ? rawPipe(kind, pitch, vcodec) : canvasPipe(W, H, pitch, vcodec);
  cleanup.push(() => pipe.close());
  out.addVideoTrack(pipe.src);
  const hasAudio = inputs.some((it) => it.audio);
  const acodec = hasAudio ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: R }) : null;
  let asrc = null;
  if (acodec) {
    asrc = new AudioBufferSource({ codec: acodec, bitrate: 192000 });
    out.addAudioTrack(asrc);
  }
  await out.start();

  // 音声は映像と並べて少しずつ足す（まとめて足すとメモリを食う）
  const feeder = asrc ? new AudioFeeder(inputs) : null;
  if (feeder) cleanup.push(() => feeder.close());
  let audioT = 0;
  const pushAudio = async (until) => {
    const n = Math.round(until * R) - Math.round(audioT * R);
    if (n <= 0) return;
    const [l, r] = await feeder.pull(n);
    const ab = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: R });
    ab.copyToChannel(l, 0); ab.copyToChannel(r, 1);
    await asrc.add(ab);
    audioT = until;
  };

  // 全クリップのコマを1本のフィルムとして順に流す
  let lastTop = null, lastSig = null, last = null, dropped = 0;
  let dedupeCi = -1, converted = false, recent = [];
  async function* stream() {
    for (let ci = 0; ci < inputs.length; ci++) {
      const clip = await openClip(inputs[ci].file);
      try {
        yield* frames(ci, pipe.open(clip.vt));
      } finally {
        clip.close();
      }
    }
  }
  async function* frames(ci, source) {
    for await (const wc of source) {
      const d = wc.duration > 0 ? wc.duration : 1 / 30;
      // 写真アプリが30fpsなどに変換すると、同じコマが続く。
      // 同じコマは捨てて、直前のコマを長く見せる（元のコマ送りに戻す）
      const sig = await pipe.look(wc);
      if (dedupeCi !== ci) { dedupeCi = ci; converted = false; recent = []; }
      const diff = lastSig && last && last.ci === ci ? frameDiff(sig, lastSig) : null;
      let dup = false;
      if (diff != null) {
        // 差がほぼ0 → 写真アプリの変換で増えたコマ。こういうコマが出た動画は「変換されている」とみなす
        if (diff < 0.06) { dup = true; converted = true; }
        // 変換されている動画では、ふだんのコマ間の差よりずっと小さければ同じコマ（圧縮のノイズで0にならない分）
        else if (converted && recent.length >= 2) {
          const med = [...recent].sort((x, y) => x - y)[recent.length >> 1];
          dup = diff < 0.4 * med;
        }
        if (!dup) { recent.push(diff); if (recent.length > 9) recent.shift(); }
      }
      if (dup) {
        last.d += d;
        dropped++;
        continue;
      }
      lastSig = sig;
      const { cv, profile, black } = pipe.keep(wc);
      let top = null;
      if (filmOK) {
        const wide = lastTop == null || (last && last.ci !== ci);
        top = trackTop(profile, H, pitch, bases[ci], wide ? bases[ci] : lastTop);
        lastTop = top;
      }
      last = { cv, d, ci, top, black };
      yield last;
    }
  }

  const totalDur = inputs.reduce((s, it) => s + it.len, 0);
  let t = 0, seen = 0, skippedHead = false;
  const emit = async (prev, cur, next) => {
    pipe.draw(cur);
    if (filmOK && cur.top != null) {
      const up = swap ? next : prev, down = swap ? prev : next;
      // 上に見えるコマ: 1コマずらし中は常に、そうでなければ別のクリップのときだけ差し替える
      if (up && up.top != null && (doShift || up.ci !== cur.ci)) pipe.above(cur.top, up.cv, up.top, blackShift(cur, up));
      if (down && down.top != null && (doShift || down.ci !== cur.ci)) pipe.below(cur.top, down.cv, down.top, blackShift(cur, down));
    }
    await pipe.add(t, cur.d);
    t += cur.d;
    if (feeder && t - audioT >= 0.5) await pushAudio(t);
    setStatus(`映像 ${cur.ci + 1}/${inputs.length} を処理中… ${Math.round(seen)}/${Math.round(totalDur)} 秒${where}`, Math.min(0.98, seen / totalDur));
    note({ at: Math.round(seen), total: Math.round(totalDur), mode: disk ? disk.mode : 'memory', stage: 'encode' });
  };
  let prev = null, cur = null;
  for await (const f of stream()) {
    seen = t + (cur ? cur.d : 0) + f.d;
    if (cur) {
      if (prev || !doShift) await emit(prev, cur, f);
      else if (feeder && !skippedHead) {
        // 1コマずらしのときは、上のコマが無い先頭は捨てる。音もその分捨てる
        await feeder.pull(Math.round(cur.d * R));
        skippedHead = true;
      }
    }
    prev = cur; cur = f;
  }
  if (cur && !doShift) await emit(prev, cur, null);  // 1コマずらしのときは最後のコマも捨てる
  if (feeder) await pushAudio(t);

  setStatus('書き出し中…', 0.99);
  note({ at: Math.round(seen), total: Math.round(totalDur), mode: disk ? disk.mode : 'memory', stage: 'finalize' });
  await out.finalize();
  resultBlob = disk ? await disk.finish() : new Blob([out.target.buffer], { type: 'video/mp4' });
  finished = true;
  note(null);
  resultUrl = URL.createObjectURL(resultBlob);
  $('#video').src = resultUrl;
  $('#outname').textContent = `${resultName}（${(resultBlob.size / 1e6).toFixed(0)} MB）`;
  $('#restored').hidden = true;
  updateSaveButtons();
  try { localStorage.setItem('filmtsugi-last', JSON.stringify(disk ? { name: resultName, size: resultBlob.size } : null)); } catch (e) {}
  resultEl.hidden = false;
  setStatus(
    (filmOK ? '完成しました。' : inputs.length === 1 ? 'フィルムのコマ枠が見つからなかったので、ずらせませんでした（元の動画のままです）。' : '完成しました（フィルムのコマ枠が見つからなかったので、普通に繋ぎました）。') +
    (hasAudio && !acodec ? ' この端末では音声を書き出せないため、音なしです。' : ''), 1);
  resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}


// ---------- 同じコマが続いているかを見る ----------
// 画面全体を 320x240 に縮めて比べる。真ん中だけだと、暗い場面で別のコマを同じと間違える。
// （写真アプリの変換で増えた同じコマは差がほぼ0、本当に別のコマは暗くても0.3以上ある）
function signature(src, W, H, cv) {
  const w = 320, h = 240;
  if (cv.width !== w) { cv.width = w; cv.height = h; }
  const c = cv.getContext('2d', { willReadFrequently: true });
  c.drawImage(src, 0, 0, W, H, 0, 0, w, h);
  const d = c.getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h * 3);
  for (let i = 0, j = 0; i < d.length; i += 4) { g[j++] = d[i]; g[j++] = d[i + 1]; g[j++] = d[i + 2]; }
  return g;
}
function frameDiff(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// 今のコマの「上の隙間の中心」より上を、上のコマの「下の隙間の中心」より上で置き換える
function drawAbove(ctx, W, pitch, curTop, nb, nbTop, shift) {
  const h = Math.round(curTop);
  if (h <= 0) return;
  const sy = Math.round(nbTop + pitch) - h;
  ctx.drawImage(nb, 0, Math.max(0, sy), W, h, 0, 0, W, h);
  matchBlack(ctx, 0, W, h, shift);
}
// 今のコマの「下の隙間の中心」より下を、下のコマの「上の隙間の中心」より下で置き換える
function drawBelow(ctx, W, H, pitch, curTop, nb, nbTop, shift) {
  const y = Math.round(curTop + pitch);
  const h = H - y;
  if (h <= 0) return;
  ctx.drawImage(nb, 0, Math.round(nbTop), W, h, 0, y, W, h);
  matchBlack(ctx, y, W, h, shift);
}
// Dehancer はコマごとに黒の色味を少しちらつかせるので、持ってきたコマの黒を今のコマの黒に合わせる
function matchBlack(ctx, y, W, h, shift) {
  if (!shift || (!shift[0] && !shift[1] && !shift[2])) return;
  const img = ctx.getImageData(0, y, W, h);
  const d = img.data;
  const [r, g, b] = shift;
  for (let i = 0; i < d.length; i += 4) { d[i] += r; d[i + 1] += g; d[i + 2] += b; } // Uint8Clamped なので 0〜255 に収まる
  ctx.putImageData(img, 0, y);
}
// そのコマの黒の色味：Dehancer の右端の余白は一面ベタの黒なので、その中央値を使う
function gapColor(cv, W, H, small) {
  if (small.width !== 8) { small.width = 8; small.height = 96; }
  const c = small.getContext('2d', { willReadFrequently: true });
  c.drawImage(cv, Math.round(W * 0.935), 0, Math.round(W * 0.05), H, 0, 0, 8, 96);
  const d = c.getImageData(0, 0, 8, 96).data;
  const ch = [[], [], []];
  for (let i = 0; i < d.length; i += 4) { ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]); }
  return ch.map((v) => { v.sort((x, y) => x - y); return v[v.length >> 1]; });
}
const blackShift = (cur, nb) => cur.black && nb.black ? [0, 1, 2].map((k) => Math.round(cur.black[k] - nb.black[k])) : null;

// ---------- キャンバスに描いてつなぐ（直接つなげない動画のとき用。raw.js の rawPipe と同じ使い方） ----------
function canvasPipe(W, H, pitch, codec) {
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const canvas = mk(), pool = Array.from({ length: 4 }, mk), used = []; // 使い回すキャンバスは4枚
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const scratch = document.createElement('canvas'), small = document.createElement('canvas'), sigCv = document.createElement('canvas');
  const src = new CanvasSource(canvas, { codec, bitrate: QUALITY_VERY_HIGH });
  let pi = 0;
  return {
    src,
    open: (vt) => new CanvasSink(vt, { width: W, height: H, fit: 'cover', poolSize: 2 }).canvases(),
    look(wc) {
      if (!used.includes(wc.canvas) && used.push(wc.canvas) > 2) release([used.shift()]); // 前の動画で使ったものは空にする
      return signature(wc.canvas, W, H, sigCv);
    },
    keep(wc) {
      const cv = pool[pi++ % pool.length];
      cv.getContext('2d').drawImage(wc.canvas, 0, 0, W, H);
      return { cv, profile: rowProfile(cv, W, H, scratch), black: gapColor(cv, W, H, small) };
    },
    draw(cur) { ctx.drawImage(cur.cv, 0, 0, W, H); },
    above(top, nb, nbTop, shift) { drawAbove(ctx, W, pitch, top, nb, nbTop, shift); },
    below(top, nb, nbTop, shift) { drawBelow(ctx, W, H, pitch, top, nb, nbTop, shift); },
    add: (t, d) => src.add(t, d),
    close() { release([canvas, ...pool, ...used]); },
  };
}

// ---------- 保存 ----------
// 大きい動画は、共有シートに渡すときにSafariがメモリに読み込んで落ちることがある。
// 先にプレビューを止めてメモリを空けてから渡す。だめなら「ファイルに保存」（ダウンロード）を使う
function resultFile() {
  return resultBlob instanceof File && resultBlob.name === resultName
    ? resultBlob : new File([resultBlob], resultName, { type: 'video/mp4' });
}
function unloadPreview() {
  const v = $('#video');
  v.pause();
  v.removeAttribute('src');
  v.load();
}
function reloadPreview() {
  if (resultUrl) $('#video').src = resultUrl;
}
// これより大きいと、共有シートに渡した瞬間にSafariが落ちることがある
const SHARE_LIMIT = 200 * 1e6;
function updateSaveButtons() {
  const big = resultBlob && resultBlob.size > SHARE_LIMIT;
  $('#save').hidden = !!big;
  $('#bignote').hidden = !big;
  $('#download').textContent = big ? 'ファイルに保存' : 'ファイルに保存（大きい動画はこちら）';
  $('#download').classList.toggle('alt', !big);
}
$('#save').addEventListener('click', async () => {
  if (!resultBlob) return;
  if (resultBlob.size > SHARE_LIMIT) { download(); return; }
  const file = resultFile();
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    unloadPreview();
    try { await navigator.share({ files: [file] }); }
    catch (e) { if (e.name !== 'AbortError') setStatus('共有できませんでした。「ファイルに保存」を試してください。', 1); }
    reloadPreview();
    return;
  }
  download();
});
$('#download').addEventListener('click', download);
function download() {
  if (!resultBlob) return;
  unloadPreview();
  const a = document.createElement('a');
  a.href = resultUrl; a.download = resultName;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(reloadPreview, 3000);
}

// 前回書き出した動画がストレージに残っていれば、もう一度保存できるようにする
async function restoreLast() {
  try {
    if (!navigator.storage || !navigator.storage.getDirectory) return;
    let last = null;
    try { last = JSON.parse(localStorage.getItem('filmtsugi-last') || 'null'); } catch (e) {}
    let run = null;
    try { run = JSON.parse(localStorage.getItem('filmtsugi-run') || 'null'); } catch (e) {}
    const f = await (await (await navigator.storage.getDirectory()).getFileHandle(TMP)).getFile();
    // 書き出しの途中で止まったファイルは壊れているので出さない
    if (!f.size || run || (last && last.size !== f.size)) return;
    resultBlob = f;
    resultName = last && last.name ? last.name : 'Dehancer.mp4';
    resultUrl = URL.createObjectURL(f);
    $('#outname').textContent = `${resultName}（${(f.size / 1e6).toFixed(0)} MB）`;
    resultEl.hidden = false;
    $('#restored').hidden = false;
    updateSaveButtons();
  } catch (e) { /* 残っていなければ何もしない */ }
}

// ---------- 落ちたときの記録（次に開いたときに表示する） ----------
let lastNote = 0;
function note(v) {
  try {
    if (v === null) { localStorage.removeItem('filmtsugi-run'); return; }
    const now = Date.now();
    if (v.stage === 'encode' && now - lastNote < 1000) return;
    lastNote = now;
    localStorage.setItem('filmtsugi-run', JSON.stringify(v));
  } catch (e) { /* 保存できなくても続ける */ }
}
function showCrashNote() {
  try {
    const v = JSON.parse(localStorage.getItem('filmtsugi-run') || 'null');
    if (!v) return;
    localStorage.removeItem('filmtsugi-run');
    const mode = { storage: 'ストレージ', storage2: 'ストレージ(2)', memory: 'メモリ' }[v.mode] || v.mode;
    setStatus(`前回の書き出しは途中で止まったようです（${v.stage === 'finalize' ? '最後の仕上げ中' : v.at + ' / ' + v.total + ' 秒のところ'}・保存先: ${mode}）。`, 0);
  } catch (e) { /* 何もしない */ }
}

// ---------- キャッシュ（iPhoneに残っている前回の書き出し）を消す ----------
async function cacheBytes() {
  let n = 0;
  try {
    const root = await navigator.storage.getDirectory();
    for (const name of [TMP]) {
      try { n += (await (await root.getFileHandle(name)).getFile()).size; } catch (_) {}
    }
  } catch (_) {}
  return n;
}
async function showCacheSize() {
  const n = await cacheBytes();
  $('#cachesize').textContent = n ? `前回の書き出しが ${(n / 1e6).toFixed(0)} MB 残っています。` : 'iPhoneに残っている動画はありません。';
  $('#clearcache').disabled = !n;
}
$('#clearcache').addEventListener('click', async () => {
  if (running) { setStatus('書き出し中は消せません。終わってから押してください。', 0); return; }
  if (!confirm('iPhoneに残っている前回の書き出しを消しますか？\n（写真やファイルに保存した動画は消えません）')) return;
  unloadPreview();
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = null; resultBlob = null;
  resultEl.hidden = true;
  try {
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry(TMP); } catch (_) {}
    // 古い版が残した一時ファイルもあれば消す（iPhoneで一覧が取れなければ飛ばす）
    try { for await (const name of root.keys()) { try { await root.removeEntry(name, { recursive: true }); } catch (_) {} } } catch (_) {}
  } catch (_) {}
  try { localStorage.removeItem('filmtsugi-last'); localStorage.removeItem('filmtsugi-run'); } catch (_) {}
  await showCacheSize();
  setStatus('キャッシュを消しました。', 0);
});

// HEVC で書き出せない端末では選べないようにする
getFirstEncodableVideoCodec(['hevc'], { width: 1920, height: 1440 }).catch(() => null).then((c) => {
  if (c) return;
  $('#hevc').disabled = true;
  $('#hevcnote').textContent = 'この端末では使えません';
});

render();
restoreLast().then(showCrashNote).then(showCacheSize);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
