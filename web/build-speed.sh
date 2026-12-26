#!/bin/sh
# 計測ページ ../docs/speed.html を作る（アプリ本体には触らない）
set -e
cd "$(dirname "$0")"
trap 'rm -f src/.film.js src/.speed.out.js' EXIT
python3 - <<'PY'
# 今のアプリと同じ計算で比べるため、app.js から画面に関係しない部分だけを抜き出す
s=open('src/app.js').read()
def cut(a,b):
    assert s.count(a)==1 and s.count(b)==1,(a,b); return s[s.index(a):s.index(b)]
head=s[:s.index("const $ = ")]
body=cut('// ---------- フィルムの形を調べる','// ---------- 繋ぐ')+cut('// ---------- 動画を開く','// ---------- 音声: ')+cut('// ---------- 下調べ: ','async function stitch(')+cut('// ---------- 同じコマが続いているか','// ---------- 保存 ')
names='openClip release survey gapScores stdPitch trackTop rowProfile signature frameDiff drawAbove drawBelow gapColor blackShift Input ALL_FORMATS BlobSource CanvasSink Output Mp4OutputFormat BufferTarget CanvasSource QUALITY_VERY_HIGH'
open('src/.film.js','w').write(head+body+'\nexport { '+', '.join(names.split())+' };\n')
PY
npx esbuild src/speed.js --bundle --minify --format=iife --target=safari16 --outfile=src/.speed.out.js
python3 - <<'PY'
html=open('src/speed.html').read(); js=open('src/.speed.out.js').read().replace('</script','<\\/script')
open('../docs/speed.html','w').write(html.replace('/*APP*/',js))
PY
