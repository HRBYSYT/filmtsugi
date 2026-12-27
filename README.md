# フィルム継ぎ

8mmフィルム風の動画（Dehancerなどで、上下に隣のコマが見えるもの）を何本も繋いで、
1本のフィルムのように見せるWebアプリです。

- 繋ぎ目の直前のコマは、下に見えている隣のコマが次の映像になる
- 繋ぎ目の直後のコマは、上に見えている隣のコマが前の映像になる
- 動画は端末の中だけで処理し、どこにも送らない（mediabunny + WebCodecs）
- ホーム画面に追加すると、オフラインで使える

## ファイル

- `web/src/` … アプリのソース（`app.js`, `index.html`。`raw.js` は速い書き出しの中身）
- `web/build.sh` … `docs/` に公開用の一式を作る（GitHub Pages はここを配信）（`npm install` のあと実行）
- `web/sw.src.js` … オフライン用。公開するたびに先頭の `VERSION` を1つ上げる（上げないとiPhone側で更新が遅れる。番号は画面のいちばん下に出る）
- `web/src/speed.*`, `web/build-speed.sh` … 書き出しの速さを端末で比べる計測ページ（`docs/speed.html`）を作る
- `filmsplice.py` … 最初に作った試作（Python + ffmpeg。`--mode roll` でコマ送り風の切り替えも作れる）
