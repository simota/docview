# DocView 曖昧さ・冗長さ監査記録

対象は作業開始時点の `main` の作業ツリーで、範囲はサーバー、CLI、`lib/`、フロントエンド全モジュール、テスト、ビルド・配布設定、README / CLAUDE.md / `docs/` である。
この表は確認・修正した項目の一覧であり、他に曖昧さや冗長さが残っていないことを保証するものではない。

状態の語彙:

- **解消確認**: 修正し、記載の検証で確認した。
- **保持**: 調べた結果、重複や差異に理由があるので残した。
- **保留**: 正しい意味を決める根拠がリポジトリにないので、仕様判断を待つ。

変更の分類:

- **明確化**: 挙動を変えない。
- **不具合修正**: 意図された挙動へ合わせる。
- **仕様変更**: 外から見える契約を変える。

## 解消した項目

| ID | 問題（場所） | 根拠 | 対応 | 分類 | 検証 | 状態 |
|---|---|---|---|---|---|---|
| L01 | 拡張子から種別への対応が 9 箇所に重複している：`server.mjs` の 3 つの Set、`main.ts`、`filetree.ts`、`album-viewer.ts`、`diff-view.ts`、`index.html` の `accept`、`--help`。箇所ごとに内容がずれていた（例: `cron.d/` 配下の画像は crontab と判定され、`--help` には一部の拡張子がなかった）。 | 各箇所の表を突き合わせて差分を確認した。 | 唯一の定義 `lib/file-types.mjs` を作った。サーバー、CLI の `--help`、ファイル選択の `accept`、`src/file-types.ts` はすべてここから導出する。`cron.d/` の規則は拡張子で判定できない場合だけに適用する。 | 明確化。ただし `cron.d/*.png` などは不具合修正 | `tests/shared-rules.test.mjs`、E2E 全体 | 解消確認 |
| L02 | Secret Safe の伏せ字処理が `server.mjs` と `src/secret-mask.ts` に逐語で重複している。 | diff が一致した。 | `lib/secret-mask.mjs` に一本化し、両側から import する。 | 明確化 | `shared-rules`、既存の Secret Safe の E2E | 解消確認 |
| L03 | HTML エスケープ関数が 14 箇所以上にあり、対象文字が 3 通りに分かれていた（`'` や `"` を扱わないものがあった）。 | 実装を比較した。 | `src/html-escape.ts`（`& < > " '`）に統一した。 | 明確化（エスケープ対象は増えるだけ） | tsc、E2E | 解消確認 |
| L04 | アクセスログの解析正規表現と status の分類が `chunked-table.ts` と `log-viewer.ts` に重複している。 | 内容が同一だった。 | `log-viewer.ts` の `parseAccessLogLine` / `statusClass` を共有する。 | 明確化 | ログ表示の E2E | 解消確認 |
| L05 | SVG 用の DOMPurify 設定が 5 箇所に重複している。 | 内容が同一だった。 | `src/svg-sanitize.ts` にまとめた。 | 明確化 | SVG / Mermaid の E2E | 解消確認 |
| L06 | `line=` の解析が `main.ts` と `locator.ts` に別々に実装されている。 | 受け付ける形式が一致していた。 | `locator.ts` の `parseLineSpec` を公開して共有する。 | 明確化 | `shared-rules`、ナビゲーションの E2E | 解消確認 |
| L07 | 死んだコード：`openImage` 引数、`currentAlbumPath` の export、テーマ関連の未使用 export、`n` キーの空分岐、`handleTabClose`、`FileCache.clear()`、サーバーの冗長な動的 import、何もしない `replace`。 | 参照を grep した。 | 削除した。 | 明確化 | tsc、unit、E2E | 解消確認 |
| L08 | `TabBar` の `onClose` が「閉じたタブ」ではなく「次に開くタブ」を受け取っていた。タブがなくなったときは `''` を渡していた。 | `tabs.ts` の呼び出し元を確認した。 | `ActiveTabClosedCallback(nextActivePath: string \| null)` に改名して型を明示した。比較タブの操作は公開メソッド `openCompareTab` / `removeTabSilently` に置き換え、private へのキャストをなくした。 | 明確化 | タブの E2E | 解消確認 |
| L09 | 文書と実装がずれていた。README のショートカット・オプション・テーマ数、`docs/llms.txt`、CLAUDE.md の API 一覧・CLI の説明・「stateless」、`docs/index.html` の「外部通信なし」の記述と npm リンク、video 設計書の Status。 | `help-modal.ts`、`main.ts`、`server.mjs`、`bin/mdv.mjs` と照合した。 | 実装に合わせて修正した。テーマ数のように変わりやすい数値は書かないことにした。 | 明確化（文書のみ） | 照合 | 解消確認 |
| L10 | `npm run dev` に API がない。`preview` スクリプトは API なしで動かない。`.npmignore` は `files` と二重で、`prepublishOnly` は `prepare` と二重。 | Vite の設定と `npm pack --dry-run` で確認した。 | Vite に `/api` のプロキシ（:4000）を追加し、手順を README と CLAUDE.md に書いた。`preview`、`prepublishOnly`、`.npmignore` は削除した。 | 仕様変更（開発手順） | プロキシ経由で tree と SSE が届くことを確認した。pack の内容は変更前後で同一。 | 解消確認 |
| L11 | backlinks と link check がリンクの相対解決を別々に実装していた。wiki-link の `.md` 補完も 3 箇所にあった。 | 実装を比較した。 | `resolveAgainstSource`、`EXTERNAL_LINK_RE`、`lib/wiki-link.mjs` を共有する。backlinks で名前だけで一致させる寛容な判定（`byName`）は意図されたものなので残し、コメントで明記した。 | 明確化 | `server-audit`、`shared-rules` | 解消確認 |
| L12 | 誤ったコメントや根拠のないコメントがあった：remote の拡張子ゲート、`safePath` の root 再解決、`/api/file/meta` の `lines`、隠しファイルの扱い、`searchFileLines` の行番号の基準など。 | 実装と実際の挙動で確認した。root が存在しなくてもサーバーは起動する。 | コメントを修正し、追記した。 | 明確化 | 確認のみ | 解消確認 |
| L13 | 名前と意味が合わない定数：`MAX_SEARCH_FILE_BYTES(_BIG)` は検索以外にも使われ、`MAX_FILE_SIZE` は文字数による警告の閾値、`SNAPSHOT_MAX_CHARS` は diff の上限と同じ値だった。 | 使用箇所を確認した。 | `MAX_SCAN_FILE_BYTES`、`LARGE_FILE_WARNING_CHARS`、`MAX_DIFF_CHARS`（export して共有）に改名した。 | 明確化 | tsc、unit | 解消確認 |
| L14 | `/api/gallery` の `root` が常に `dir` と同じ値だった。 | 実装上、両者は同値。フロントエンドは `root` を使っていない。 | `root` を削除した。互換のための旧 `/api/album` はそのまま残す。 | 仕様変更（応答フィールドの削除） | gallery / album の E2E | 解消確認 |
| L15 | `serveRawFile` と `/api/file` の本体がほぼ重複していた。 | diff で確認した。 | `serveFile(req, res, filePath, lineRange)` に統合した。 | 明確化 | `server-audit`、E2E | 解消確認 |
| L16 | 監視対象外の判定と git status の除外規則が別々に実装されていた。親ディレクトリの区間には除外が効いていなかった。 | 実装を比較した。 | `isSkippedPath` を共有する。 | 不具合修正 | unit、ライブ更新の E2E | 解消確認 |
| L17 | バイト数の表示関数が 3 つあり、表記が違っていた。 | 実装を比較した。 | `src/format-bytes.ts` に統一した。アルバムの表示は「12.0 MB」から「12 MB」になり、GB にも対応した。 | 仕様変更（表示） | E2E | 解消確認 |
| L18 | localStorage へのアクセスに try/catch がない箇所と、ある箇所が混在していた。ストレージが無効なブラウザーでは例外になる。 | 呼び出し箇所を確認した。 | `src/prefs.ts` 経由に統一した。保存済みデータとの互換のため、キー名は変えていない。 | 不具合修正 | tsc、E2E | 解消確認 |
| L19 | API ごとの規約の違い（行番号の 0 始まり・1 始まり、root の表記 `'.'` と `''`、打ち切りの通知方法）が文書化されていなかった。 | 実装と既存テストで確認した。 | ワイヤー契約なので変更せず、CLAUDE.md の API 一覧と JSDoc に明記した。 | 明確化 | 照合 | 解消確認 |
| L20 | 文字コード判定に使う標本の大きさが経路ごとに違っていた。全体読みは 200 KB、行範囲読みと行数推定は 4–8 KB。そのため、ASCII の前置きの後に Shift_JIS が始まるファイルは、分割読み込みとファイル内検索で文字化けした。 | 再現テストを書き、修正前のサーバーで失敗することを確認した。 | `detectFileEncoding` と `ENCODING_SAMPLE_BYTES`（判定器の窓と同じ値）に一本化した。 | 不具合修正 | `server-audit` の新しいテスト | 解消確認 |
| L21 | JSON 応答の組み立てが約 65 箇所で手書きされていた。`charset` や `no-store` の有無が箇所ごとに違った。 | grep で確認した。 | `sendJson` に統一した。独自のヘッダーを付ける応答は明示的なまま残した。 | 不具合修正（ヘッダーが揃った） | unit、E2E | 解消確認 |
| L22 | コピーボタンがクリップボードへの書き込みを await せず、失敗しても成功と表示していた。 | コードを確認した。既存の E2E は、書き込みが拒否されたときに成功と表示しないことを要求している。 | `src/clipboard.ts` の `writeClipboard` に統一した。セキュアコンテキストで拒否された場合は失敗を伝え、旧来の手段への切り替えは非セキュアコンテキストでのみ行う。 | 不具合修正 | `media-audit` の E2E | 解消確認 |

## 保持した重複・差異

| 対象 | 理由 |
|---|---|
| 旧 `/api/album` | テストが固定している互換契約である。 |
| backlinks の `byName` による一致 | コミット dd984e8 で意図的に入ったもので、テストもある。 |
| アプリ資産と利用者ファイルで別々の MIME 表 | 責務が異なる（配信用の資産と閲覧対象）。 |
| ファイルツリーのアイコン表 | 種別判定ではなく表示の都合による。 |
| アルバム専用のトースト | 独自の CSS と印刷時の規則がある。 |
| localStorage のキー名の不統一 | 保存済みデータとの互換のため。 |
| `compare=` のカンマ形式 | テストのある既存のディープリンク。 |
| テスト側の `findMatches` と `ENCODING_MAP` の独立コピー | 実装から独立した期待値の役割を持つ。 |
| `safePath` がリクエストごとに root を realpath すること | root は起動後に作られたり差し替えられたりしうる。 |
| `launchDefaultApp` の 501 ガード | 関数自身の事前条件である。 |
| `gitFileStatus` の粗い語彙 | git status とは別の概念を表す。 |

## 保留（仕様判断が必要）

| 対象 | 必要な判断 |
|---|---|
| link check が `.txt` を対象外にしている一方、ビューアーと backlinks は Markdown として扱う | 対象範囲を揃えるかどうか。履歴に理由が残っていない。 |
| backlinks の抽出器が、コードブロック内のリンクや参照リンクの扱いで link check と異なる | 揃えると結果が変わるため、仕様を決める必要がある。 |
| クライアントの相対解決の変種：`main` は root より上の `../` を root で止め、`html-viewer` は null を返し、`/api/raw` の URL エンコード方式も異なる | どれを正とするか。 |
| 未知の CLI フラグが黙って無視される | エラーにするかどうか。 |
