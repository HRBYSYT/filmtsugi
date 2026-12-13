#!/bin/sh
# dist/ に、そのまま置けば動く一式を作る
set -e
cd "$(dirname "$0")"
mkdir -p dist
npx esbuild src/app.js --bundle --minify --format=iife --target=safari16 --outfile=dist/app.js
python3 - <<'PY'
html=open('src/index.html').read()
js=open('dist/app.js').read().replace('</script','<\\/script')
open('dist/index.html','w').write(html.replace('/*APP*/',js))
PY
rm dist/app.js
cp sw.src.js dist/sw.js
cp manifest.src.json dist/manifest.json
python3 make_icon.py dist
ls -la dist
