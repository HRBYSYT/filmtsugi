#!/bin/sh
# ../docs/ に、そのまま置けば動く一式を作る
set -e
cd "$(dirname "$0")"
mkdir -p ../docs
npx esbuild src/app.js --bundle --minify --format=iife --target=safari16 --outfile=../docs/app.js
python3 - <<'PY'
html=open('src/index.html').read()
js=open('../docs/app.js').read().replace('</script','<\\/script')
open('../docs/index.html','w').write(html.replace('/*APP*/',js))
PY
rm ../docs/app.js
cp sw.src.js ../docs/sw.js
cp manifest.src.json ../docs/manifest.json
python3 make_icon.py ../docs
ls -la ../docs
