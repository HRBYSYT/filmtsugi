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
  goBtn.disabled = clips.length < 2 || clips.some((c) => c.err || c.dur == null);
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

$('#pick').addEventListener('change', (e) => {
  addFiles([...e.target.files]);
  e.target.value = '';
});

// ---------- フィルムの形を調べる ----------
// コマとコマの間の黒い横帯（隙間）を探し、その中心のyを返す
function findGaps(ctx, w, h) {
  const x0 = Math.floor(w * 0.26), x1 = Math.floor(w * 0.83);
  const data = ctx.getImageData(x0, 0, x1 - x0, h).data;
  const rowW = x1 - x0;
  const gaps = [];
  let start = -1;
  const minRun = Math.max(6, Math.round(h * 0.01));
  for (let y = 0; y <= h; y++) {
    let dark = false;
    if (y < h) {
      let sum = 0;
      const step = 4; // 4pxおきに見る
      let n = 0;
      for (let x = 0; x < rowW; x += step) {
        const k = (y * rowW + x) * 4;
        sum += data[k] + data[k + 1] + data[k + 2];
        n++;
      }
      dark = sum / n / 3 < 25;
    }
    if (dark && start < 0) start = y;
    else if (!dark && start >= 0) {
      if (y - start >= minRun) gaps.push((start + y - 1) / 2);
      start = -1;
    }
  }
  return gaps;
}

function analyze(cv, W, H, scratch) {
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(cv, 0, 0, W, H);
  const g = findGaps(ctx, W, H);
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
  const swap = $('#swap').checked;
  try {
    await stitch(swap);
  } catch (e) {
    console.error(e);
    setStatus('エラー: ' + (e.message || e), 0);
  }
  goBtn.disabled = false;
}

async function stitch(swap) {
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
  scratch.width = W; scratch.height = H;

  // 各クリップの最初と最後のコマを取り出して、隙間の位置を調べる
  const edges = [];
  for (const it of inputs) {
    const sink = new CanvasSink(it.vt, { width: W, height: H, fit: 'cover' });
    const firstC = await sink.getCanvas(it.first);
    const first = copyCanvas(firstC.canvas, W, H);
    // 最後のコマ: 最後のフレームの開始時刻を探す
    let lastC = null;
    for await (const wc of sink.canvases(Math.max(it.first, it.dur - 0.5))) lastC = wc;
    const last = copyCanvas(lastC.canvas, W, H);
    edges.push({ first, last, fa: analyze(first, W, H, scratch), la: analyze(last, W, H, scratch) });
  }
  // コマの間隔（ピッチ）
  const pitches = [];
  for (const e of edges) for (const a of [e.fa, e.la]) if (a.top != null && a.bottom != null) pitches.push(a.bottom - a.top);
  pitches.sort((a, b) => a - b);
  const pitch = pitches.length ? Math.round(pitches[pitches.length >> 1]) : null;
  const filmOK = pitch && pitch > H * 0.5 && pitch < H;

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

  const totalDur = inputs.reduce((s, it) => s + (it.dur - it.first), 0);
  let t = 0;
  const actx = asrc ? new OfflineAudioContext(2, 48000, 48000) : null;

  for (let ci = 0; ci < inputs.length; ci++) {
    const it = inputs[ci];
    const clipStart = t;
    const sink = new CanvasSink(it.vt, { width: W, height: H, fit: 'cover', poolSize: 2 });
    let frames = [];
    // 最後のコマを判定するため、1コマ遅れで書き出す
    let pending = null;
    const flush = async (wc, isFirst, isLast) => {
      ctx.drawImage(wc.canvas, 0, 0, W, H);
      if (filmOK) {
        if (isFirst && ci > 0) drawNeighbor(ctx, W, H, pitch, it, edges[ci].fa, edges[ci - 1].last, edges[ci - 1].la, swap ? 'below' : 'above');
        if (isLast && ci < inputs.length - 1) drawNeighbor(ctx, W, H, pitch, it, edges[ci].la, edges[ci + 1].first, edges[ci + 1].fa, swap ? 'above' : 'below');
      }
      const d = wc.duration > 0 ? wc.duration : 1 / 30;
      await vsrc.add(t, d);
      t += d;
      setStatus(`映像 ${ci + 1}/${inputs.length} を処理中…`, Math.min(0.98, t / totalDur));
    };
    let idx = 0;
    for await (const wc of sink.canvases()) {
      if (pending) {
        await flush(pending.wc, pending.idx === 0, false);
      }
      // poolSize があるのでコピーしておく
      pending = { wc: { canvas: copyCanvas(wc.canvas, W, H), duration: wc.duration }, idx };
      idx++;
    }
    if (pending) await flush(pending.wc, pending.idx === 0, true);

    // 音声: 映像と同じ長さに揃えて足す
    if (asrc) {
      const len = Math.round((t - clipStart) * 48000);
      const buf = actx.createBuffer(2, Math.max(1, len), 48000);
      if (it.at && (await it.at.canDecode())) {
        const asink = new AudioBufferSink(it.at);
        for await (const ab of asink.buffers()) {
          const off = Math.round((ab.timestamp - it.first) * 48000);
          const src = ab.buffer;
          const ratio = src.sampleRate / 48000;
          for (let ch = 0; ch < 2; ch++) {
            const s = src.getChannelData(Math.min(ch, src.numberOfChannels - 1));
            const d = buf.getChannelData(ch);
            const n = Math.floor(s.length / ratio);
            for (let k = 0; k < n; k++) {
              const di = off + k;
              if (di >= 0 && di < d.length) d[di] = s[Math.floor(k * ratio)];
            }
          }
        }
        // 繋ぎ目のプチッという音を防ぐ短いフェード
        const f = Math.min(480, len >> 2);
        for (let ch = 0; ch < 2; ch++) {
          const d = buf.getChannelData(ch);
          for (let k = 0; k < f; k++) { const g = k / f; d[k] *= g; d[d.length - 1 - k] *= g; }
        }
      }
      await asrc.add(buf);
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
    (filmOK ? '完成しました。' : '完成しました（フィルムのコマ枠が見つからなかったので、普通に繋ぎました）。') +
    (hasAudio && !acodec ? ' この端末では音声を書き出せないため、音なしです。' : ''), 1);
  resultEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function copyCanvas(src, W, H) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  c.getContext('2d').drawImage(src, 0, 0, W, H);
  return c;
}

// 隣のクリップのコマを、上下に見えている隙間の外側に描く
// cur: 今のコマの隙間位置, nb: 隣のクリップのコマ画像, nba: その隙間位置
function drawNeighbor(ctx, W, H, pitch, it, cur, nb, nba, where) {
  if (cur.top == null || nba.top == null) return;
  if (where === 'below') {
    // 今のコマの下の隙間の中心から下を、隣のコマの「上の隙間の中心から下」で置き換える
    const y = Math.round(cur.top + pitch);
    const h = H - y;
    if (h <= 0) return;
    const sy = Math.round(nba.top);
    ctx.drawImage(nb, 0, sy, W, h, 0, y, W, h);
  } else {
    // 今のコマの上の隙間の中心から上を、隣のコマの「下の隙間の中心から上」で置き換える
    const h = Math.round(cur.top);
    if (h <= 0) return;
    const sy = Math.round(nba.top + pitch) - h;
    ctx.drawImage(nb, 0, Math.max(0, sy), W, h, 0, 0, W, h);
  }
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
