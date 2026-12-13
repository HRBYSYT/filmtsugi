#!/usr/bin/env python3
"""
filmsplice: 8mm風（Dehancer等）の「フィルムストリップ見え」動画を、
フィルムが本当に流れているように繋ぐ試作。

仕組み
- 各コマから「1ピッチ分の帯」（コマ間の黒い隙間の中心〜次の隙間の中心）を切り出す
- それを縦に並べた仮想フィルムストリップを作り、窓（出力フレーム）で覗く
- 繋ぎ目では
    * 上下に見えている隣のコマを、本当に隣のクリップの画に差し替える
    * mode=roll のときはストリップを1コマ分スライドさせて次のクリップへ送る
      （モーションブラー付き）
"""
import argparse, json, subprocess, sys
import numpy as np

W, H = 1920, 1440


def probe(path):
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate", "-of", "json", path],
        capture_output=True, text=True, check=True).stdout
    s = json.loads(out)["streams"][0]
    n, d = s["r_frame_rate"].split("/")
    return s["width"], s["height"], float(n) / float(d)


def read_frames(path, w, h):
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "rawvideo",
                        "-pix_fmt", "rgb24", "-"], capture_output=True, check=True)
    return np.frombuffer(p.stdout, np.uint8).reshape(-1, h, w, 3)


def find_gaps(frame):
    """コマ間の黒い隙間（横帯）を探して中心のy座標を返す"""
    h, w, _ = frame.shape
    m = frame[:, int(w * 0.26):int(w * 0.83)].mean(axis=(1, 2))
    dark = m < 25
    runs, start = [], None
    for y, d in enumerate(dark):
        if d and start is None:
            start = y
        elif not d and start is not None:
            if y - start > 15:
                runs.append((start + y - 1) / 2)
            start = None
    return runs


def measure_pitch(frames):
    ps = []
    for f in frames[::3]:
        g = find_gaps(f)
        if len(g) >= 2:
            ps.append(g[1] - g[0])
    return int(round(np.median(ps)))


class Clip:
    def __init__(self, path, pitch=None):
        self.path = path
        w, h, self.fps = probe(path)
        assert (w, h) == (W, H) or True
        self.w, self.h = w, h
        self.frames = read_frames(path, w, h)
        self.pitch = pitch or measure_pitch(self.frames)
        # 各コマの上側の隙間の中心（ゲートの揺れ＝weave込み）
        self.top = []
        for f in self.frames:
            g = find_gaps(f)
            cand = [y for y in g if y < self.h / 2]
            self.top.append(cand[-1] if cand else (self.top[-1] if self.top else 168))
        self.top = np.array(self.top)

    def band(self, i):
        """i番目のコマの1ピッチ分の帯 (pitch x W x 3) を返す"""
        f = self.frames[i]
        y0 = int(round(self.top[i]))
        y0 = max(0, min(self.h - self.pitch, y0))
        return f[y0:y0 + self.pitch]


def compose(strip, offset, pitch, h):
    """strip: 帯のリスト（上から順）。offset: 出力y=0 が strip上のどこか（px）"""
    out = np.empty((h, strip[0].shape[1], 3), np.float32)
    y = 0
    pos = offset
    while y < h:
        k = int(np.floor(pos / pitch))
        r = int(pos - k * pitch)
        k = max(0, min(len(strip) - 1, k))
        take = min(pitch - r, h - y)
        out[y:y + take] = strip[k][r:r + take]
        y += take
        pos += take
    return out


def ease(t):
    # 映写機がコマを送るような、加速→減速
    return 0.5 - 0.5 * np.cos(np.pi * t)


def render(clips, out_path, mode="roll", roll_frames=6, direction="up",
           blur_samples=16, splice_mark=False):
    fps = clips[0].fps
    pitch = clips[0].pitch
    h, w = clips[0].h, clips[0].w
    print(f"fps={fps} pitch={pitch}", file=sys.stderr)

    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
         "-s", f"{w}x{h}", "-r", str(fps), "-i", "-",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "16",
         "-preset", "medium", "-colorspace", "bt709", "-color_primaries",
         "bt709", "-color_trc", "bt709", out_path + ".video.mp4"],
        stdin=subprocess.PIPE)

    def emit(img):
        enc.stdin.write(np.clip(img, 0, 255).astype(np.uint8).tobytes())

    sgn = 1 if direction == "up" else -1   # up: 次のコマは下から上がってくる

    def strip_window(prev_b, cur_b, next_b, top):
        """普通の1コマ: 中央=cur, 上=prev, 下=next（direction=downなら逆）"""
        if sgn < 0:
            prev_b, next_b = next_b, prev_b
        strip = [prev_b, cur_b, next_b]
        return compose(strip, pitch - top, pitch, h)

    K = roll_frames if mode == "roll" else 0
    timeline = []  # (clip_idx, frame_idx) を通常再生するもの、と遷移の記述
    for ci, c in enumerate(clips):
        n = len(c.frames)
        s = K if ci > 0 else 0
        e = n - K if ci < len(clips) - 1 else n
        for fi in range(s, e):
            timeline.append(("play", ci, fi))
        if ci < len(clips) - 1 and K > 0:
            timeline.append(("roll", ci))

    def neighbor(ci, fi, d):
        """フィルム上で隣にあるコマ（クリップ境界をまたぐ）"""
        fi2 = fi + d
        if 0 <= fi2 < len(clips[ci].frames):
            return clips[ci].band(fi2)
        if d > 0 and ci + 1 < len(clips):
            return clips[ci + 1].band(min(len(clips[ci + 1].frames) - 1, K + fi2 - len(clips[ci].frames)))
        if d < 0 and ci > 0:
            pc = clips[ci - 1]
            return pc.band(max(0, len(pc.frames) - K - 1 - (-fi2 - 1)))
        return clips[ci].band(fi)

    def splice_line(img, y):
        """スプライス（テープ継ぎ）の跡を隙間に描く"""
        y = int(y)
        if 0 < y < h - 3:
            img[y - 1:y + 2, :] = img[y - 1:y + 2, :] * 0.4 + 140 * 0.6
            img[y - 14:y + 15, :int(w * 0.04)] *= 1.0
        return img

    for item in timeline:
        if item[0] == "play":
            _, ci, fi = item
            c = clips[ci]
            first = fi == (K if ci > 0 else 0) and ci > 0
            last = fi == len(c.frames) - 1 - (K if ci < len(clips) - 1 else 0) + (0) and ci < len(clips) - 1
            near_edge = (fi - (K if ci > 0 else 0) < 1 and ci > 0) or \
                        (len(c.frames) - (K if ci < len(clips) - 1 else 0) - fi <= 1 and ci < len(clips) - 1)
            if mode == "cut" and near_edge or mode == "roll" and near_edge:
                img = strip_window(neighbor(ci, fi, -1), c.band(fi), neighbor(ci, fi, 1), c.top[fi])
                if splice_mark:
                    if (fi == 0 or (mode == "roll" and fi == K)) and ci > 0:
                        img = splice_line(img, c.top[fi] if sgn > 0 else c.top[fi] + pitch)
                    else:
                        img = splice_line(img, c.top[fi] + pitch if sgn > 0 else c.top[fi])
                emit(img)
            else:
                emit(c.frames[fi].astype(np.float32))
        else:
            _, ci = item
            A, B = clips[ci], clips[ci + 1]
            nA = len(A.frames)
            for j in range(K):
                ia, ib = nA - K + j, j
                ba, bb = A.band(ia), B.band(ib)
                bprev = A.band(ia - 1)
                bnext = B.band(min(ib + 1, len(B.frames) - 1))
                # weaveはAからBへ滑らかに
                t = (j + 1) / (K + 1)
                top = A.top[ia] * (1 - t) + B.top[ib] * t
                acc = np.zeros((h, w, 3), np.float32)
                for s in range(blur_samples):
                    # 1コマ分の露光時間中の移動をサンプリング（シャッター開角 ~180°）
                    tt = (j + 0.5 * s / max(1, blur_samples - 1)) / K
                    tt = min(1.0, tt)
                    off = ease(tt) * pitch
                    if sgn > 0:
                        strip = [bprev, ba, bb, bnext]
                        o = pitch - top + off
                    else:
                        strip = [bnext, bb, ba, bprev]
                        o = 2 * pitch - top - off
                    acc += compose(strip, o, pitch, h)
                img = acc / blur_samples
                if splice_mark:
                    # スプライス位置（A帯とB帯の境界）
                    yb = (2 * pitch - (pitch - top + ease(j / K + 0.25 / K) * pitch)) if sgn > 0 else \
                         (2 * pitch - (2 * pitch - top - ease(j / K + 0.25 / K) * pitch))
                    img = splice_line(img, yb)
                # 送り中は少し明るくちらつく（映写機の光漏れ感）
                img *= 1.0 + 0.06 * np.sin(np.pi * (j + 0.5) / K)
                emit(img)

    enc.stdin.close()
    enc.wait()

    # 音声: ロール分だけクロスフェード
    inputs = []
    for c in clips:
        inputs += ["-i", c.path]
    n = len(clips)
    if n == 1:
        filt = "[1:a]anull[a]"
    else:
        d = max(0.02, K / fps) if K else 0.02
        filt, last = "", "[1:a]"
        for i in range(1, n):
            o = f"[x{i}]" if i < n - 1 else "[a]"
            filt += f"{last}[{i+1}:a]acrossfade=d={d:.4f}:c1=tri:c2=tri{o};"
            last = o
        filt = filt.rstrip(";")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", out_path + ".video.mp4", *inputs,
                    "-filter_complex", filt, "-map", "0:v", "-map", "[a]",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest",
                    out_path], check=True)
    subprocess.run(["rm", "-f", out_path + ".video.mp4"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="+")
    ap.add_argument("-o", "--output", default="out.mp4")
    ap.add_argument("--mode", choices=["roll", "cut"], default="roll")
    ap.add_argument("--roll-frames", type=int, default=6)
    ap.add_argument("--direction", choices=["up", "down"], default="up")
    ap.add_argument("--splice-mark", action="store_true")
    a = ap.parse_args()
    clips = [Clip(p) for p in a.inputs]
    pitch = clips[0].pitch
    for c in clips[1:]:
        c.pitch = pitch
    render(clips, a.output, a.mode, a.roll_frames, a.direction,
           splice_mark=a.splice_mark)


if __name__ == "__main__":
    main()
