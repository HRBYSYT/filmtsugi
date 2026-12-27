// 動画のコマを画像（RGB）に変えずに、元のデータ（明るさY＋色U,V）のまま上下をつなぎ替える。
// キャンバスを通すやり方に比べて、iPhone 13 mini で約3.8倍、iPhone 17 で約6.5倍速い（2026-12の計測）
import { VideoSampleSink, VideoSampleSource, VideoSample, QUALITY_VERY_HIGH } from 'mediabunny';
// 書き出したデータに記録された色の情報を読むため、ライブラリの中の関数を直接使う（公開されていないので、更新するときは注意）
import { deserializeAvcDecoderConfigurationRecord, deserializeHevcDecoderConfigurationRecord, parseAvcSps, parseHevcSps } from '../node_modules/mediabunny/dist/modules/src/codec-data.js';
import { COLOR_PRIMARIES_MAP_INVERSE as PRIMARIES, TRANSFER_CHARACTERISTICS_MAP_INVERSE as TRANSFER, MATRIX_COEFFICIENTS_MAP_INVERSE as MATRIX } from '../node_modules/mediabunny/dist/modules/src/misc.js';

const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
const median = (v) => { v.sort((x, y) => x - y); return v[v.length >> 1]; };
const colorOf = ({ primaries, transfer, matrix, fullRange }) => ({ primaries, transfer, matrix, fullRange });

// この動画を直接つなげるか調べる。つなげるなら形式を表す文字列を返す（全部の動画で同じ文字列なら、一緒につなげる）
export async function rawKind(vt, first) {
  if (await vt.getRotation() || await vt.getFlip()) return null;
  const sample = await new VideoSampleSink(vt).getSample(first);
  if (!sample) return null;
  try {
    const W = vt.displayWidth, H = vt.displayHeight, { format } = sample;
    if (format !== 'NV12' && format !== 'I420') return null;
    if (W % 2 || H % 2 || sample.allocationSize() !== W * H * 3 / 2) return null;
    const lay = await sample.copyTo(new Uint8Array(W * H * 3 / 2));
    return JSON.stringify([W, H, format, colorOf(sample.colorSpace), lay.map(({ offset, stride }) => ({ offset, stride }))]);
  } finally { sample.close(); }
}

export function rawPipe(kind, pitch, codec) {
  const [W, H, format, color, layout] = JSON.parse(kind);
  // P: Y・U・V それぞれの 開始位置 / 1行の長さ / 間隔。NV12 は U と V が交互に並ぶ
  const [y, u, v] = layout, P = [{ o: y.offset, s: y.stride, d: 1 }];
  if (format === 'NV12') P.push({ o: u.offset, s: u.stride, d: 2 }, { o: u.offset + 1, s: u.stride, d: 2 });
  else P.push({ o: u.offset, s: u.stride, d: 1 }, { o: v.offset, s: v.stride, d: 1 });
  const [ky, y0, kc] = color.fullRange ? [1, 0, 1] : [255 / 219, 16, 255 / 224];
  const pool = Array.from({ length: 4 }, () => new Uint8Array(W * H * 3 / 2)), out = new Uint8Array(W * H * 3 / 2);
  let pi = 0;

  const range = (n, from, to) => Array.from({ length: n }, (_, k) => Math.min(to - 1, Math.floor(from + (to - from) * (k + 0.5) / n)));
  const xs = Int32Array.from(range(960, 0, W)), ys = Int32Array.from(range(720, 0, H)); // 320x240 の1マスにつき 3x3 か所を見る
  const edgeX = range(8, W * 0.935, W * 0.985), edgeY = range(96, 0, H);

  // nb の from 行目からを、出来上がりの at 行目から n 行分写す。add は明るさ・色ごとの足し算（黒を合わせる）
  const paste = (nb, from, at, n, add) => {
    if (n <= 0) return;
    P.forEach((p, c) => {
      const half = c ? 1 : 0, a = (at + half) >> half, b = (at + n + half) >> half, sy = from >> half, w = W >> half, k = add ? add[c] : 0;
      const table = k ? Uint8Array.from({ length: 256 }, (_, i) => clamp(i + k)) : null;
      for (let r = a, q = sy; r < b; r++, q++) {
        const i = p.o + Math.min((H >> half) - 1, q) * p.s, j = p.o + r * p.s;
        if (!table && p.d === 1) out.set(nb.subarray(i, i + w), j);
        else if (table) for (let x = 0, e = w * p.d; x < e; x += p.d) out[j + x] = table[nb[i + x]];
        else for (let x = 0, e = w * p.d; x < e; x += p.d) out[j + x] = nb[i + x];
      }
    });
  };

  // Safari は、書き出したデータの色の情報を実際と違う値で知らせてくることがある。
  // そのままファイルに書くと再生したときに色が変わるおそれがあるので、データ自体に記録された値に直す
  const onEncodedPacket = (_, meta) => {
    const d = meta && meta.decoderConfig;
    if (!d) return;
    let vui = null;
    try {
      const b = d.description, bytes = ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b);
      vui = codec === 'hevc'
        ? parseHevcSps(deserializeHevcDecoderConfigurationRecord(bytes).arrays.find((a) => a.nalUnitType === 33).nalUnits[0]) // 33 = SPS
        : parseAvcSps(deserializeAvcDecoderConfigurationRecord(bytes).sequenceParameterSets[0]);
    } catch (e) { console.warn(e); }
    const told = vui && vui.matrixCoefficients !== 2;
    d.colorSpace = told ? {
      primaries: PRIMARIES[vui.colourPrimaries] ?? color.primaries, transfer: TRANSFER[vui.transferCharacteristics] ?? color.transfer,
      matrix: MATRIX[vui.matrixCoefficients] ?? color.matrix, fullRange: !!vui.fullRangeFlag,
    } : { ...color, fullRange: vui ? !!vui.fullRangeFlag : color.fullRange };
  };
  const src = new VideoSampleSource({ codec, bitrate: QUALITY_VERY_HIGH, onEncodedPacket });

  return {
    src,
    open: (vt) => new VideoSampleSink(vt).samples(),
    // コマを読み込み、320x240 に縮めたもの（同じコマかを見る用）を返す
    async look(sample) {
      const buf = pool[pi % pool.length];
      try {
        if (sample.format !== format) throw new Error('動画の途中で形式が変わりました');
        await sample.copyTo(buf);
      } finally { sample.close(); }
      const [Y, U, V] = P, g = new Uint8Array(320 * 240 * 3);
      for (let cy = 0, j = 0; cy < 240; cy++) {
        const r0 = Y.o + ys[cy * 3] * Y.s, r1 = Y.o + ys[cy * 3 + 1] * Y.s, r2 = Y.o + ys[cy * 3 + 2] * Y.s;
        const h = ys[cy * 3 + 1] >> 1, ru = U.o + h * U.s, rv = V.o + h * V.s;
        for (let cx = 0; cx < 320; cx++) {
          const a = xs[cx * 3], b = xs[cx * 3 + 1], c = xs[cx * 3 + 2];
          const l = ((buf[r0 + a] + buf[r0 + b] + buf[r0 + c] + buf[r1 + a] + buf[r1 + b] + buf[r1 + c] + buf[r2 + a] + buf[r2 + b] + buf[r2 + c]) / 9 - y0) * ky;
          const du = (buf[ru + (b >> 1) * U.d] - 128) * kc, dv = (buf[rv + (b >> 1) * V.d] - 128) * kc;
          g[j++] = clamp(l + 1.5748 * dv); g[j++] = clamp(l - 0.1873 * du - 0.4681 * dv); g[j++] = clamp(l + 1.8556 * du);
        }
      }
      return g;
    },
    // 読み込んだコマを取っておき、各行の明るさ（コマ枠を探す用）と黒の色を返す
    keep() {
      const buf = pool[pi++ % pool.length], [Y, U, V] = P, profile = new Float32Array(H);
      const x0 = Math.floor(W * 0.26), x1 = Math.floor(W * 0.83), n = Math.ceil((x1 - x0) / 2), c0 = x0 >> 1, c1 = x1 >> 1, cn = Math.ceil((c1 - c0) / 4);
      let tint = 0;
      for (let r = 0; r < H; r++) {
        let l = 0;
        for (let x = x0, i = Y.o + r * Y.s; x < x1; x += 2) l += buf[i + x];
        if (!(r & 1)) { // 赤・緑・青の平均 ＝ 明るさ ＋ 0.5561×U ＋ 0.3689×V
          let su = 0, sv = 0;
          for (let x = c0, i = U.o + (r >> 1) * U.s, k = V.o + (r >> 1) * V.s; x < c1; x += 4) { su += buf[i + x * U.d]; sv += buf[k + x * V.d]; }
          tint = (0.5561 * (su / cn - 128) + 0.3689 * (sv / cn - 128)) * kc;
        }
        profile[r] = Math.max(0, (l / n - y0) * ky + tint);
      }
      const black = P.map((p, c) => {
        const vals = [];
        for (const r of edgeY) for (const x of edgeX) vals.push(buf[c ? p.o + (r >> 1) * p.s + (x >> 1) * p.d : p.o + r * p.s + x]);
        return median(vals);
      });
      return { cv: buf, profile, black };
    },
    draw(cur) { out.set(cur.cv); },
    above(top, nb, nbTop, add) { const h = Math.round(top); paste(nb, Math.max(0, Math.round(nbTop + pitch) - h), 0, h, add); },
    below(top, nb, nbTop, add) { const r = Math.round(top + pitch); paste(nb, Math.round(nbTop), r, H - r, add); },
    async add(t, d) {
      const frame = new VideoFrame(out, { format, codedWidth: W, codedHeight: H, layout, colorSpace: color, timestamp: Math.round(t * 1e6), duration: Math.round(d * 1e6) });
      const s = new VideoSample(frame, { timestamp: t, duration: d });
      try { await src.add(s); } finally { s.close(); }
    },
    close() {},
  };
}
