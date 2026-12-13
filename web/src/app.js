import {
  Input, ALL_FORMATS, BlobSource, CanvasSink, AudioBufferSink,
  Output, Mp4OutputFormat, BufferTarget, CanvasSource, AudioBufferSource,
  QUALITY_VERY_HIGH, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from 'mediabunny';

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
async function addFiles(files) {
  for (const file of files) {
    const c = { id: nextId++, file, name: file.name, thumb: null, dur: null, err: null };
    clips.push(c);
    render();
    try {
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) throw new Error('映像トラックがありません');
      if (!(await vt.canDecode())) throw new Error('この端末では読めない形式です');
      c.dur = await vt.computeDuration();
      c.shot = await shotDate(input, file);
      const sink = new CanvasSink(vt, { width: 240 });
      const w = await sink.getCanvas(await vt.getFirstTimestamp());
      c.thumb = await toDataURL(w.canvas);
    } catch (e) {
      c.err = e.message || String(e);
    }
    render();
  }
}


// ---------- 撮影日 ----------
// 1) 動画の中の撮影日時（撮った場所の日付のまま） 2) ファイル名の dehancer-<ミリ秒>
// 3) 動画の作成日時 4) ファイルの更新日時
async function shotDate(input, file) {
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  try {
    const tags = await input.getMetadataTags();
    const cd = tags.raw && tags.raw['com.apple.quicktime.creationdate'];
    const m = typeof cd === 'string' && cd.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    const fm = file.name.match(/(\d{13})/);
    if (fm) {
      const d = new Date(+fm[1]);
      if (d.getFullYear() > 2000 && d.getFullYear() < 2100) return ymd(d);
    }
    if (tags.date instanceof Date && !isNaN(tags.date) && tags.date.getFullYear() > 1971) return ymd(tags.date);
  } catch (e) { /* 読めなければ次へ */ }
  return file.lastModified ? ymd(new Date(file.lastModified)) : null;
}

// いちばん多い撮影日（同数なら早い日）→ Dehancer_YYMMDD
function outputName() {
  const count = {};
  for (const c of clips) if (c.shot) count[c.shot] = (count[c.shot] || 0) + 1;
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

function render() {
  listEl.innerHTML = clips.map((c, i) => `
    <li data-id="${c.id}">
      <span class="num">${i + 1}</span>
      <span class="thumb" data-grip>${c.thumb ? `<img src="${c.thumb}" alt="">` : ''}</span>
      <span class="meta">
        <span class="name">${esc(c.name)}</span>
        <span class="sub">${c.err ? '<b class="err">' + esc(c.err) + '</b>' : c.dur != null ? c.dur.toFixed(1) + ' 秒' + (c.shot ? ' ・ ' + c.shot.replace(/-/g, '/') + ' 撮影' : '') : '読み込み中…'}</span>
      </span>
      <span class="btns">
        <button class="ic" data-act="del" aria-label="削除">×</button>
        <span class="ic grip" data-grip aria-hidden="true">≡</span>
      </span>
    </li>`).join('');
  $('#empty').hidden = clips.length > 0;
  const single = clips.length === 1;
  const shiftOn = $('#shift').checked;
  // 1本だけのときは「1コマずらし」だけをする
  goBtn.textContent = single ? '1コマずらす' : '繋げる';
  goBtn.disabled = clips.length === 0 || (single && !shiftOn) || clips.some((c) => c.err || c.dur == null);
  $('#singlehint').hidden = !(single && !shiftOn);
}

listEl.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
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
  drag = { li, items, from, to: from, rects, y0: e.clientY, id: e.pointerId };
});
listEl.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const { li, items, from, rects } = drag;
  const dy = e.clientY - drag.y0;
  li.style.transform = `translateY(${dy}px)`;
  // 掴んだ行の中心がどこにあるかで、行き先を決める
  const mid = rects[from].top + rects[from].height / 2 + dy;
  let to = 0;
  for (let k = 0; k < rects.length; k++) {
    if (k !== from && mid > rects[k].top + rects[k].height / 2) to++;
  }
  drag.to = to;
  const step = rects[from].height + 8;
  items.forEach((el, k) => {
    if (k === from) return;
    let shift = 0;
    if (from < to && k > from && k <= to) shift = -step;
    if (from > to && k < from && k >= to) shift = step;
    el.style.transform = shift ? `translateY(${shift}px)` : '';
  });
});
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
function analyze(cv, W, H, scratch) {
  const sw = 64;
  if (scratch.width !== sw || scratch.height !== H) { scratch.width = sw; scratch.height = H; }
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  const x0 = Math.floor(W * 0.26), x1 = Math.floor(W * 0.83);
  ctx.drawImage(cv, x0, 0, x1 - x0, H, 0, 0, sw, H);
  const g = findGaps(ctx, sw, H);
  const top = g.filter((y) => y < H / 2).pop();
  const bottom = g.find((y) => y > H / 2);
  return { top, bottom };
}

// ---------- 繋ぐ ----------
goBtn.addEventListener('click', run);

async function run() {
  goBtn.disabled = true;
  resultEl.hidden = true;
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultBlob = null;
  try {
    await stitch($('#swap').checked, $('#shift').checked);
  } catch (e) {
    console.error(e);
    setStatus('エラー: ' + (e.message || e), 0);
  }
  render();
}

async function stitch(swap, shift) {
  setStatus('準備中…', 0);
  const inputs = [];
  for (const c of clips) {
    const input = new Input({ source: new BlobSource(c.file), formats: ALL_FORMATS });
    const vt = await input.getPrimaryVideoTrack();
    const at = await input.getPrimaryAudioTrack();
    inputs.push({ c, input, vt, at, first: await vt.getFirstTimestamp(), dur: await vt.computeDuration() });
  }
  const W = inputs[0].vt.displayWidth, H = inputs[0].vt.displayHeight;
  const scratch = document.createElement('canvas');

  // コマの間隔（ピッチ）を、各クリップの最初のコマから調べる
  const pitches = [];
  for (const it of inputs) {
    const sink = new CanvasSink(it.vt, { width: W, height: H, fit: 'cover' });
    const wc = await sink.getCanvas(it.first);
    const a = analyze(wc.canvas, W, H, scratch);
    if (a.top != null && a.bottom != null) pitches.push(a.bottom - a.top);
  }
  pitches.sort((x, y) => x - y);
  const pitch = pitches.length ? Math.round(pitches[pitches.length >> 1]) : null;
  const filmOK = !!pitch && pitch > H * 0.5 && pitch < H;
  const doShift = shift && filmOK;

  // 出力の準備
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc'], { width: W, height: H });
  if (!vcodec) throw new Error('この端末では動画を書き出せません');
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const vsrc = new CanvasSource(canvas, { codec: vcodec, bitrate: QUALITY_VERY_HIGH });
  out.addVideoTrack(vsrc);
  const hasAudio = inputs.some((it) => it.at);
  const acodec = hasAudio ? await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 }) : null;
  let asrc = null;
  if (acodec) {
    asrc = new AudioBufferSource({ codec: acodec, bitrate: 192000 });
    out.addAudioTrack(asrc);
  }
  await out.start();

  // 全クリップのコマを1本のフィルムとして順に流す。使い回すキャンバスは4枚
  const pool = Array.from({ length: 4 }, () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; });
  let pi = 0;
  let lastTop = null;
  const clipDur = inputs.map(() => 0); // クリップごとの映像の長さ（音声合わせ用）
  const firstDur = [], lastDur = [];
  async function* stream() {
    for (let ci = 0; ci < inputs.length; ci++) {
      const sink = new CanvasSink(inputs[ci].vt, { width: W, height: H, fit: 'cover', poolSize: 2 });
      let k = 0;
      for await (const wc of sink.canvases()) {
        const cv = pool[pi++ % pool.length];
        cv.getContext('2d').drawImage(wc.canvas, 0, 0, W, H);
        const d = wc.duration > 0 ? wc.duration : 1 / 30;
        let a = filmOK ? analyze(cv, W, H, scratch) : {};
        // 隙間が見つからないコマは、直前のコマの位置を使う
        if (a.top == null || (a.bottom != null && Math.abs(a.bottom - a.top - pitch) > pitch * 0.05)) a = { top: lastTop };
        else lastTop = a.top;
        clipDur[ci] += d;
        if (k === 0) firstDur[ci] = d;
        lastDur[ci] = d;
        k++;
        yield { cv, d, ci, top: a.top };
      }
    }
  }

  const totalDur = inputs.reduce((s, it) => s + (it.dur - it.first), 0);
  let t = 0, seen = 0;
  const emit = async (prev, cur, next) => {
    ctx.drawImage(cur.cv, 0, 0, W, H);
    if (filmOK && cur.top != null) {
      const up = swap ? next : prev, down = swap ? prev : next;
      // 上に見えるコマ: 1コマずらし中は常に、そうでなければ別のクリップのときだけ差し替える
      if (up && up.top != null && (doShift || up.ci !== cur.ci)) drawAbove(ctx, W, pitch, cur.top, up.cv, up.top);
      if (down && down.top != null && (doShift || down.ci !== cur.ci)) drawBelow(ctx, W, H, pitch, cur.top, down.cv, down.top);
    }
    await vsrc.add(t, cur.d);
    t += cur.d;
    setStatus(`映像 ${cur.ci + 1}/${inputs.length} を処理中…`, Math.min(0.98, seen / totalDur));
  };
  let prev = null, cur = null;
  for await (const f of stream()) {
    seen += f.d;
    if (cur) {
      // 1コマずらしのときは、上のコマが無い先頭は捨てる
      if (prev || !doShift) await emit(prev, cur, f);
    }
    prev = cur; cur = f;
  }
  if (cur && !doShift) await emit(prev, cur, null);  // 1コマずらしのときは最後のコマも捨てる

  // 音声: 各クリップを映像と同じ長さに揃えて並べる（捨てたコマの分は削る）
  if (asrc) {
    const R = 48000;
    const bufs = [];
    for (let ci = 0; ci < inputs.length; ci++) {
      const it = inputs[ci];
      const len = Math.max(1, Math.round(clipDur[ci] * R));
      const buf = new AudioBuffer({ numberOfChannels: 2, length: len, sampleRate: R });
      if (it.at && (await it.at.canDecode())) {
        const asink = new AudioBufferSink(it.at);
        for await (const ab of asink.buffers()) {
          const off = Math.round((ab.timestamp - it.first) * R);
          const src = ab.buffer;
          const ratio = src.sampleRate / R;
          for (let ch = 0; ch < 2; ch++) {
            const sd = src.getChannelData(Math.min(ch, src.numberOfChannels - 1));
            const dd = buf.getChannelData(ch);
            const n = Math.floor(sd.length / ratio);
            for (let k = 0; k < n; k++) {
              const di = off + k;
              if (di >= 0 && di < len) dd[di] = sd[Math.floor(k * ratio)];
            }
          }
        }
      }
      bufs.push(buf);
    }
    const head = doShift ? Math.round(firstDur[0] * R) : 0;
    const tail = doShift ? Math.round(lastDur[inputs.length - 1] * R) : 0;
    for (let ci = 0; ci < bufs.length; ci++) {
      let b = bufs[ci];
      const s0 = ci === 0 ? head : 0;
      const s1 = b.length - (ci === bufs.length - 1 ? tail : 0);
      const n = Math.max(1, s1 - s0);
      const nb = new AudioBuffer({ numberOfChannels: 2, length: n, sampleRate: R });
      for (let ch = 0; ch < 2; ch++) {
        const d = b.getChannelData(ch).subarray(s0, s0 + n);
        nb.copyToChannel(d, ch);
        // 繋ぎ目のプチッという音を防ぐ短いフェード
        const dd = nb.getChannelData(ch);
        const fl = Math.min(480, n >> 2);
        for (let k = 0; k < fl; k++) { const g = k / fl; dd[k] *= g; dd[n - 1 - k] *= g; }
      }
      await asrc.add(nb);
    }
  }

  setStatus('書き出し中…', 0.99);
  await out.finalize();
  resultBlob = new Blob([out.target.buffer], { type: 'video/mp4' });
  resultUrl = URL.createObjectURL(resultBlob);
  $('#video').src = resultUrl;
  resultName = outputName();
  $('#outname').textContent = resultName;
  resultEl.hidden = false;
  setStatus(
    (filmOK ? '完成しました。' : inputs.length === 1 ? 'フィルムのコマ枠が見つからなかったので、ずらせませんでした（元の動画のままです）。' : '完成しました（フィルムのコマ枠が見つからなかったので、普通に繋ぎました）。') +
    (hasAudio && !acodec ? ' この端末では音声を書き出せないため、音なしです。' : ''), 1);
  resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function copyCanvas(src, W, H) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  c.getContext('2d').drawImage(src, 0, 0, W, H);
  return c;
}

// 今のコマの「上の隙間の中心」より上を、上のコマの「下の隙間の中心」より上で置き換える
function drawAbove(ctx, W, pitch, curTop, nb, nbTop) {
  const h = Math.round(curTop);
  if (h <= 0) return;
  const sy = Math.round(nbTop + pitch) - h;
  ctx.drawImage(nb, 0, Math.max(0, sy), W, h, 0, 0, W, h);
}
// 今のコマの「下の隙間の中心」より下を、下のコマの「上の隙間の中心」より下で置き換える
function drawBelow(ctx, W, H, pitch, curTop, nb, nbTop) {
  const y = Math.round(curTop + pitch);
  const h = H - y;
  if (h <= 0) return;
  ctx.drawImage(nb, 0, Math.round(nbTop), W, h, 0, y, W, h);
}

// ---------- 保存 ----------
$('#save').addEventListener('click', async () => {
  if (!resultBlob) return;
  const name = resultName;
  const file = new File([resultBlob], name, { type: 'video/mp4' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = resultUrl; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
});

render();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
