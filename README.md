# 請求書デスク

請求書PDFを読み取り、原本と並べて直し、登録口座と照合して、全銀協の総合振込ファイルを作るローカルアプリです。複数の会社の支払業務を受託する使い方を想定し、支払う会社ごとに、振込先の口座と振込依頼人を分けて管理します。銀行への接続や送金は行いません。

画面、CLI、MCPサーバーがあり、どれも同じ台帳と検査を使います。請求書の一覧から全銀ファイルの保存までは、[AIエージェントに任せる](#aiエージェントでの一覧と全銀出力)こともできます。

| 用語 | 意味 |
|---|---|
| 請求先 | 支払う会社 |
| 請求元 | 請求書を発行した会社 |
| 依頼人 | 全銀ファイルに入れる、出金側の名義と口座 |
| 顧客マスター | 請求元の振込先口座。請求先ごとに登録する |
| 台帳 | 請求書、設定、出力履歴を保存するSQLiteファイル |

## 導入と起動

次の3つが必要です。原本のパスはPOSIX形式だけに対応し、動作はLinuxで確認しています。

- Node.js 22（22.21.1以降）
- pnpm 10
- Poppler の `pdfinfo` と `pdftoppm`（Ubuntu系では `poppler-utils`）

リポジトリの直下で実行します。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

[http://127.0.0.1:8765/](http://127.0.0.1:8765/) を開きます。終了は Ctrl+C です。台帳がなければ、起動時に作ります。

| 指定 | 内容 |
|---|---|
| なし | 通常台帳 `.local/invoices.sqlite3` を使う |
| `--demo` | 検証用台帳 `.local/demo/invoices.sqlite3` を使う。銀行コードは0000に固定する |
| `--db パス` | 別の台帳を使う。相対パスは、コマンドを実行したフォルダが基準 |
| `--port 番号` | ポートを変える。`0` は空いている番号 |

通常台帳と検証用台帳は、ポートを分ければ同時に開けます。アプリを更新するときは、`pnpm start` を終了してから install と build をやり直してください。

`pnpm dev` は開発用です。ビルドなしで起動し、コードの変更をすぐ反映します。指定は `pnpm start` と同じです。

AIの送信先や台帳の場所を変えるときは、[設定例](.env.example)を `.env` に複製して書き換え、アプリを再起動します。同じ名前の環境変数があれば、そちらを優先します。

```sh
test -f .env || cp .env.example .env
chmod 600 .env
```

## 架空の請求書で試す

同梱の架空データだけで、取り込みから全銀ファイルの作成まで試せます。AIには送信しません。

1. `pnpm start --demo` で起動し、画面を開きます。
2. 左のメニューの「設定」から請求先を追加し、次の値を保存します。

   | 項目 | 値 |
   |---|---|
   | 会社名 | `架空商事株式会社` |
   | 依頼人コード | `0000000000` |
   | 依頼人名 | `ﾃｽﾄ ｿｳｷﾝﾌｶ` |
   | 銀行コード | `0000`（入力済み） |
   | 支店コード | `000` |
   | 預金種目 | 普通 |
   | 口座番号 | `0000000` |

3. 「顧客マスター」の「CSVを読み込む」で `tests/fixtures/demo.csv` を選び、「全件を置き換える」を押します。
4. 「PDFを取り込む」で、原本フォルダに `tests/fixtures` の絶対パスを設定し、`demo.pdf` を選びます。登録方法は「JSONを読み込む」にして `tests/fixtures/demo.json` を指定し、取り込みます。
5. 一覧から請求書を開き、原本と入力値を見比べます。「振込先」で請求額の13,200円を振込額に転記し、「確認を完了」から確認済みにします。
6. 一覧に戻ってチェックを入れ、「全銀出力」を押します。振込指定日に、見本の支払期限と同じ `2028/02/29` を入力します。内容を確かめて作成すると、ファイルをダウンロードできます。

作成したファイルの名前は `TEST-` で始まります。**銀行には取り込まないでください。** 手順5まで進めた台帳では、手順6の代わりに[CLIの例](#aiエージェントでの一覧と全銀出力)もそのまま実行できます。

## 画面の使い方

### 一覧

- 請求先ごとにまとめて表示し、請求先を決められない請求書は「未分類」として先頭に置きます。状態と請求先で絞り込み、請求元・請求先・宛名・請求番号・ファイル名で検索できます。列見出しを押すと、会社ごとのまとまりの中で並べ替えます。
- チェックは「AI追加読み取り」と「全銀出力」で共用します。絞り込みや詳細への移動では消えず、表示外の選択件数も示します。ページを再読み込みすると消え、別の画面で変更された行は選択から外れます。
- 「請求合計」は表示中の請求額、「振込合計」は表示外も含めた選択分の振込額です。

### 詳細

- 行を押すと、原本と編集欄を並べて開きます。境界はドラッグで動かせます。左右の矢印で、一覧に並んだ順に前後の請求書へ移れます。
- 日付は年、月、日の順に入力します。`20281203` や `2028/12/3` は `2028/12/03` になります。カレンダーからも選べます。
- 「明細・税」の表は、セルを選んで文字を打つと入力できます。Tab で次の列、Enter で下の行へ移ると確定し、Escape で元に戻ります。原本に記載のない欄は空欄にし、0円と区別してください。
- 「振込先」では、登録名義と原本の名義を見比べ、実際の振込額を入力します。請求額と違うときは、差額の理由をメモに残します。
- 原本、請求先、口座、振込額を確かめたら、「確認を完了」から確認済みにします。「次の要確認へ」で、未確認の請求書を続けて開けます。
- 上部のファイル名を押すと、原本のパス、保存済みのJSON、AIの読取結果の比較を開けます。

## ステータスと出力履歴

| 状態 | 内容 | 編集 | 全銀出力 |
|---|---|---|---|
| 要確認 | 取り込んだ請求書、または確認をやり直す請求書 | できる | できない |
| 確認済み | 原本・請求先・口座・振込額を人が確認した請求書 | できる。編集後は再確認が必要 | できる |
| 出力済み | 全銀ファイルに含めた請求書 | 要確認に戻して編集 | 再出力の確認が必要 |
| 支払い済み | 人が支払いを確かめて記録した請求書 | 要確認に戻して編集 | できない |

- 状態の表示を押すと、変更のメニューが開きます。「確認済み」を選ぶと確認の画面に進み、確認済みの請求書で「出力済み」を選ぶと、その1件の全銀出力に進みます。
- 全銀出力は1社ずつです。選択にほかの会社、要確認、支払い済み、未分類が混ざる間や、依頼人が未設定の間は使えず、ボタンの横に理由を表示します。
- 支払い済みは手動の記録です。銀行での処理結果は確認しません。出力済みから支払い済みに変えた請求書は、出力済みに戻せます。
- 出力したことのある請求書を再び出力すると、新しい出力番号のファイルになります。作成前に過去の出力を表示し、二重振込にならないことの確認を求めます。同じファイルが必要なだけなら、出力履歴から再取得してください。
- 出力履歴には、出力番号、作成日時（日本時間）、振込指定日、請求先、請求元、請求番号、振込額、ファイル名が残ります。請求書を編集しても、過去の記録とファイルは変わりません。左のメニューからは全件、詳細からはその請求書を含む出力だけを表示します。

## 原本の取り込み

PDF本体はアップロードしません。このPCの原本フォルダにあるファイルと照合し、その場所を台帳に記録します。

1. 「PDFを取り込む」で原本フォルダを設定します。「参照…」から選ぶか、絶対パスを入力します。台帳ごとに1か所を記憶し、後から変えても登録済みの請求書には影響しません。
2. PDFかフォルダをドロップするか、「PDFを選択」「フォルダを選択」で選びます。「パスで指定」では、原本フォルダからの相対パスか絶対パスを使えます。
3. 照合結果を確かめ、登録方法を選んで取り込みます。

| 登録方法 | 内容 |
|---|---|
| 手入力（既定） | 空欄の下書きを作る。AIには送信しない |
| AIで読み取る | 表示されたAIに、全ページの画像と抽出手順・スキーマを送信する |
| JSONを読み込む | 別に抽出したJSONを使う。PDFを1件だけ選んだときに使え、スキーマに合わなければ登録しない |

- 1ファイルを1件の請求書として扱います。1〜16ページ、25 MiB以下、描画後の画像の合計は48 MiB以下です。フォルダは配下を含めて500件までで、隠しフォルダとシンボリックリンクは対象外です。
- 原本フォルダに一致するPDFがないか、同じPDFが複数あるときは取り込めません。原本フォルダを絞ると、選択済みのPDFを照合し直します。
- 同じ内容のPDFは、ファイル名が違っても重ねて登録しません。
- 取り込んだ後も、原本は元の場所で保管してください。表示、AI追加読み取り、確認の完了、全銀出力のたびに、登録時と同じ内容かを確かめます。移動したときは、移動先のPDFをもう一度取り込みます。内容が同じなら、番号、編集内容、状態を保ったまま紐付き直します。作成済みの全銀ファイルは、原本がなくても再取得できます。

### AI追加読み取りと比較

「AI追加読み取り」では、一覧で選んだ請求書や開いている請求書を、別のAIでも読み取って比べられます。送信先は設定中のAIが選ばれた状態で始まり、ほかのAIも選べます。1件ずつ送信し、途中で残りを中止できます。

- 比較結果は、AIとモデルごとに最新の1件を保存します。取り込み時の値と異なる欄は黄色で示し、差のある項目だけに絞れます。
- 読み取っただけでは、編集値も状態も変わりません。「編集欄に反映」を使うと振込額は空欄になるため、見直して保存し、確認をやり直してください。
- 税率別内訳の対象額には、税抜と確かめられる金額だけを読み取ります。税込の対象額しかない請求書では空欄にし、理由を「確認事項」に残します。税込額や逆算した値で埋めないでください。
- 非課税の明細も金額を残し、確認事項に記録します。小計に非課税分が含まれると、税率別の対象額との差が警告に出ます。

### CLIでの取り込み

CLIでは、原本フォルダの設定に関係なく、ファイルやフォルダを直接指定できます。

```sh
pnpm -s cli import ./input/ --ai
pnpm -s cli import ./input/請求書.pdf --manual
pnpm -s cli import ./input/請求書.pdf --from-json ./extract.json
pnpm -s cli compare --ids 1 2 --providers claude chatgpt antigravity
pnpm -s cli list
pnpm -s cli show 1
```

AIに送信するのは `import --ai` と `compare` だけです。`--providers` を省くと、設定中のAIだけに送信します。`show` は口座番号を含むデータを表示するため、保存や共有に注意してください。

## AIとログイン

`.env` の `AI_PROVIDER` で、読み取りに使うAIを選びます。ログインは各社のクライアントで済ませておきます。アプリはログイン情報を保存しません。`AI_MODEL` が空なら、各サービスの既定のモデルを使います。

| AI_PROVIDER | 利用経路 | 必要なもの |
|---|---|---|
| chatgpt（既定） | [Codex SDK](https://learn.chatgpt.com/docs/codex-sdk) | Codex に [ChatGPT でログイン](https://learn.chatgpt.com/docs/auth#login-caching)していること |
| claude | [Claude Agent SDK](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) | PATH上の Claude Code（`claude`）に、Claude のアカウントでログインしていること |
| antigravity | [Antigravity CLI](https://antigravity.google/docs/cli/headless/#structured-output-with-a-schema) | PATH上の `agy` にログインしていること |
| antigravity で `ANTIGRAVITY_MODE=sdk` | Google Vertex AI | [Google CloudのADC](https://cloud.google.com/docs/authentication) と `GOOGLE_CLOUD_PROJECT` |

`ANTIGRAVITY_MODE` の既定は `cli` で、`agy` の既存のログインを使います。`sdk` は、Antigravity も `agy` のログインも使わず、Google Cloud の認証情報（ADC）で Google Vertex AI に直接送信します。課金と Vertex AI API を有効にしたプロジェクトが必要です。`GOOGLE_CLOUD_LOCATION` の既定は `global`、`AI_MODEL` が空のときのモデルは `gemini-4-hydrogen` です。画面の送信先には「Google Vertex AI」と表示します。

- アプリから各社のクライアントに渡すのは、ページの画像、抽出手順、スキーマだけです。PDFの隠しテキストや添付物、請求先の登録名、顧客マスター、依頼人、編集値は渡しません。画像に写っている情報はすべて送信されるため、送信先の利用条件、請求先との契約、社内のルールを確認してください。
- クライアントが、自身の既定の指示などを加えて送信することがあります。同梱の Codex 0.180.0 では、日付、タイムゾーン、一時フォルダのパスと、利用者個人の `~/.codex/AGENTS.md` の内容も送られます。`AGENTS.override.md` があればそちらを、`CODEX_HOME` を設定していればその中のファイルを使います。これらのファイルに顧客の情報を書かないでください。
- Codex を使うには、プログラムを実行できる一時フォルダが必要です。一時フォルダが noexec の環境では、環境変数 `TMPDIR` に実行できるフォルダを指定してください。
- APIキーは使いません。ログインや利用枠に問題があれば処理を止め、別のAIには切り替えません。1件の読み取りは10分で打ち切ります。
- 実際のAIでは、ChatGPT（Codex）、Claude、Antigravity CLI の3つで、架空の請求書の読み取りを確かめています。`ANTIGRAVITY_MODE=sdk` での実際の読み取りは未確認です。どのAIでも、使い始めるときは1件だけ取り込み、結果を原本と見比べてください。

## 請求先の設定

「設定」で、支払う会社ごとに会社名、別名、依頼人（依頼人コード、依頼人名、出金口座）を登録します。依頼人は後からでも登録できますが、未設定の会社は全銀出力できません。

- 請求書の宛名を会社名・別名と照合し、1社だけに一致すれば自動で割り当てます。字幅、空白、「御中」「様」、㈱などの表記差は吸収し、前株と後株は区別します。照合はこのPCの中で行います。
- 宛名が空欄か未登録、または複数の会社に一致する請求書は「未分類」になり、確認の完了と全銀出力を止めます。ほかの会社の顧客マスターや依頼人では代用しません。
- 割り当てを直すときは、詳細の「請求先」で会社を選んで保存します。同じ宛名が続くなら、別名に追加してください。
- 会社名は、ほかの会社の会社名・別名と重ねて登録できません。同じ別名を複数の会社に登録すると、その宛名の請求書は未分類になります。
- 会社名を変えても、顧客マスターと依頼人は引き継ぎます。以前の会社名宛ての請求書も割り当てるなら、以前の会社名を別名に残してください。
- 登録を変えると、割り当てと口座の照合をやり直し、結果が変わった確認済みの請求書を要確認に戻します。出力済みと支払い済みの状態と、作成済みの出力履歴は変わりません。
- 検証用台帳の銀行コードは0000だけ、通常台帳は0000以外です。

## 顧客マスター

請求先ごとに、請求元の振込先口座を登録します。「顧客マスター」で会社を選び、1口座1行のCSV（[見本](tests/fixtures/demo.csv)）を読み込みます。日本語ヘッダーのひな形も画面から保存できます。文字コードはUTF-8か Shift_JIS（CP932）、画面で読み込めるのは4 MiBまでです。コードと口座番号は、表計算ソフトでも文字列として扱ってください。

| 列 | 英語ヘッダー | 値 |
|---|---|---|
| 顧客ID | customer_id | 顧客を識別する文字列。複数口座に同じIDを使用可能 |
| 顧客名 | customer_name | 請求元の登録名称 |
| 銀行コード | bank_code | 数字4桁 |
| 支店コード | branch_code | 数字3桁 |
| 口座種別 | account_type | 普通1、当座2、貯蓄4、その他9。日本語も可 |
| 口座番号 | account_number | 数字1〜7桁、左ゼロ埋め |
| 口座名義カナ | account_holder_kana | 銀行に登録された表記。全銀用の半角30バイト以内 |

CSVを反映すると、選んだ請求先の口座が全件置き換わります。反映する前に、登録口座数と、照合できる・警告が出る・確認を解除する請求書の件数を表示します。照合結果が変わった確認済みの請求書は、要確認に戻ります。出力済みと支払い済みは状態を保ちますが、登録内容が変わった請求書を再出力するには、要確認に戻して確認し直します。

```sh
pnpm -s cli --demo customers tests/fixtures/demo.csv --client 架空商事株式会社
pnpm -s cli --demo customers tests/fixtures/demo.csv --client 架空商事株式会社 --apply
```

CLIでは、`--apply` を付けるまで件数の確認だけを行います。`--client` には会社名か別名を指定し、登録が1社だけなら省けます。

照合では、その請求先に登録した口座だけを使います。銀行・支店・預金種目・口座番号が一致する1件に絞り、請求元と口座名義を登録値と比べます。字幅、空白、法人格の略記、口座名義カナの大小などの表記差は吸収し、前株と後株の違いや別の法人種別は同じとみなしません。未登録、複数候補、情報不足、名称の不一致があれば警告し、確認の完了を止めます。全銀ファイルには登録名義を使い、請求書の読取値も残します。

## AIエージェントでの一覧と全銀出力

Claude Code や Codex などのAIエージェントに頼むと、画面を開かずに、請求書の一覧と検索、全銀ファイルの検査、作成、保存、履歴の確認、再取得まで進められます。「架空商事の確認済みを、2028年2月29日振込で全銀ファイルにして保存して」のように、会社、振込指定日、任せる範囲を伝えてください。エージェントが従う手順は [zengin-transfer](.agents/skills/zengin-transfer/SKILL.md) にあります。

原本との照合と確認の完了、支払い済みの記録、請求先の設定は、人が画面で行います。CLIとMCPは画面を起動しなくても動き、画面と同時にも使えます。画面を再読み込みすると、結果が反映されます。

結果に入る会社名、別名、宛名、請求元、請求番号、日付、金額、ファイル名、保存先は、利用中のAIサービスに渡ります。口座番号、口座名義、依頼人の登録内容、メモ、全銀ファイルの本文は入りません。

```sh
pnpm -s cli --demo list_clients
pnpm -s cli --demo list_invoice --client 架空商事株式会社 --status approved
pnpm -s cli --demo preview_zengin --client 架空商事株式会社 --date 2028-02-29
pnpm -s cli --demo export_zengin --client 架空商事株式会社 --date 2028-02-29 --preview-id 検査で返った値 --confirm
pnpm -s cli --demo list_exports --client 架空商事株式会社
pnpm -s cli --demo download_zengin --batch-id 作成で返った番号
```

例は検証用台帳を使います。通常台帳では `--demo` を外し、別の台帳は代わりに `--db 台帳のパス` を付けます。`-s` を省くと、pnpmの表示が結果のJSONに混ざります。MCPには同じ名前のツールがあり、同じ項目を返します。

| 操作 | CLIの指定 | MCPの引数 | 返るJSONの主な項目 |
|---|---|---|---|
| list_clients | なし | なし | clients（id、name、aliases、sender_configured、invoice_counts、approved_unexported_amount） |
| list_invoice | --client-id、--client、--unassigned のいずれか、--status、--query | client_id、unassigned、status、query | invoices、count、amount_sum、total_sum |
| preview_zengin | --client-id か --client、--date、--ids | client_id、transfer_date、invoice_ids | preview_id、client_name、transfer_date、invoices、count、total、bytes、reexport_count、excluded_counts |
| export_zengin | 検査と同じ指定、--preview-id、--confirm、--allow-reexport、--output-dir | 検査と同じ引数、preview_id、confirmed、allow_reexport | batch_id、path、saved、count、total、bytes |
| list_exports | --client-id か --client | client_id | exports（batch_id、transfer_date、client_name、count、total、invoices）、count |
| download_zengin | --batch-id、--output-dir | batch_id | batch_id、path、created、bytes |

- `--client` には登録した会社名か別名、`--client-id` には list_clients の id を指定します。`--query` は画面の検索と同じ項目から探します。
- 一覧の status は draft が要確認、approved が確認済み、exported が出力済み、paid が支払い済みです。amount は振込額、total は請求額、batch_id は最新の出力番号で、一度も出力していなければ null です。
- 検査の invoices では、amount が振込額、invoice_total が請求額です。検査と作成の total は振込額の合計です。
- `--ids` を省くと、その会社の確認済みのうち、一度も出力していない請求書だけが対象です。一部だけを選ぶときや出力済みを含めるときは、`--ids 1 2` のように指定します。
- 作成には、検査と同じ会社・日付・ID、検査で返った preview_id、`--confirm` が必要です。検査の後に請求書や設定が変わると作成を断るため、検査からやり直してください。
- 過去に出力した請求書を作り直すときは、前のファイルで振り込まれておらず、未実行の振込予約も残っていないことを確かめ、`--ids` と `--allow-reexport` を付けます。
- ファイルは台帳と同じ階層の `exports/` に、本人だけが読み書きできる権限で保存します。保存先は `--output-dir` で変えられ、ハードリンクを作れるローカルのフォルダを使います。内容の違う同名のファイルは上書きしません。
- 再取得の created は、新しく保存すると true、同じ内容のファイルがすでにあると false です。どちらも成功で、path のファイルを使えます。
- どの結果にも demo が入り、検証用台帳なら true です。履歴の created_at はUTCです。

CLIの結果は次の3通りです。終了コードが1のときは、標準エラーの code で見分けます。

| 結果 | 出力 | 終了コード |
|---|---|---|
| 成功 | 標準出力に結果のJSON | 0 |
| 条件に合わず断った | 標準エラーに error と code のJSON。台帳とファイルは変わらない | 1。オプションの誤りは2 |
| 台帳に記録した後、保存だけに失敗した | 標準エラーに、code が not_saved、saved が false で、batch_id の入ったJSON | 1 |

保存だけに失敗したとき、対象の請求書はすでに出力済みです。もう一度作成せず、保存先と空き容量を確かめてから、返った batch_id を download_zengin に指定してください。MCPでは、断った理由をツールのエラーとして、保存だけの失敗を saved が false の結果として返します。

### MCPでの接続

MCPサーバーは標準入出力（stdio）で動き、AIクライアントが起動します。次のコマンドを登録します。`/path/to/invoice-agent` は実際の場所に置き換えてください。

```sh
pnpm --dir /path/to/invoice-agent --silent mcp --demo
```

- `--silent` は必ず付けます。省くと、pnpmの表示が通信に混ざります。
- 台帳と保存先は起動時に決まり、ツールの引数では変えられません。通常台帳は `--demo` を外し、別の台帳は代わりに `--db /path/to/ledger.sqlite3` を付けます。保存先は `--output-dir /path/to/exports` で変えます。
- エージェントが台帳を取り違えないよう、登録名は `invoice-agent-demo` と `invoice-agent` のように台帳ごとに分けてください。
- 会社は client_id で指定するため、先に list_clients で id を調べます。
- クライアントから pnpm や Node.js が見つからないときは、pnpm を絶対パスで書き、Node.js のフォルダを含む `PATH` を環境変数に設定します。

## 全銀ファイルと確認事項

[全銀協の総合振込レイアウト](https://www.zenginkyo.or.jp/fileadmin/res/abstract/efforts/system/jba_protocol_pc.pdf#page=38)と[群馬銀行の記入例](https://www.gunmabank.co.jp/hojin/biznb/service/pdf/z_format1.pdf)を参照した暫定仕様です。使う銀行やサービスが決まったら、固定値、改行、名義に使える文字、出金情報を照合し、銀行側で受入試験を行ってください。

- 総合振込21、コード区分0、Shift_JIS、1レコード120バイトです。ヘッダー、請求書ごとに明細1件、合計、エンドの順に並びます。銀行名と支店名は空白、手形交換所0000、新規0、顧客コードは0を20桁、振込指定7、識別は空白とします。
- 改行は、既定では入れません。通常台帳で `ZENGIN_NEWLINE=crlf` にすると、最終行を含む各レコードの後ろに2バイトを追加します。
- 1ファイルにつき、請求先、出金口座、振込指定日は各1つです。ファイルに入る日付は月日だけです。銀行営業日の調整や手数料の控除は行いません。
- 依頼人には[請求先の設定](#請求先の設定)の値を使います。依頼人コード10桁、依頼人名40バイト以内、銀行コード4桁、支店コード3桁、預金種目1・2・9、口座番号1〜7桁です。
- 振込額は1〜9,999,999,999円の整数で、請求額と異なるときは理由の入力が必要です。数量と単価、明細、税率別内訳に差があれば確認を促します。
- 同じ請求先に、請求元・請求番号・発行日がすべて同じ確認済み・出力済み・支払い済みの請求書や、過去の出力記録があれば止めます。請求元は、㈱などの表記差を同じとみなします。請求先が未分類のものも対象に含めます。番号がない、または番号の表記が違う別のスキャンは検出できないため、目視で確認してください。

## CLI・画面・APIの対応

| CLI | 画面 | API |
|---|---|---|
| import --manual / --ai | PDFを取り込む | POST /api/source/files または /api/source/resolve で原本を照合し、POST /api/import |
| import --from-json | 登録方法の「JSONを読み込む」 | POST /api/import の mode を json |
| import --schema | 「抽出項目の設定」 | POST /api/import の schema |
| compare | 一覧と詳細の「AI追加読み取り」 | GET /api/providers、POST /api/compare |
| なし | 顧客マスターの登録口座 | GET /api/customers?client_id=N |
| customers --client | 顧客マスターの「CSVを読み込む」 | POST /api/customers/preview?client_id=N |
| customers --client --apply | 続けて「全件を置き換える」 | POST /api/customers?version=V&client_id=N |
| list、list_invoice | 請求書一覧 | GET /api/invoices |
| show | 詳細の「保存済みJSON」 | GET /api/invoices/N の data |
| check、preview_zengin | 全銀出力の「出力内容を確認」 | POST /api/batches/preview |
| なし | 詳細の「下書き保存」「確認を完了」 | PUT /api/invoices/N |
| なし | 状態のメニュー | POST /api/invoices/N/status |
| list_clients | 設定の請求先一覧 | GET /api/invoices の clients |
| なし | 設定での登録と変更 | POST /api/clients、PUT /api/clients/N |
| export_zengin | 全銀出力の「全銀ファイルを作成」 | POST /api/batches |
| list_exports | 出力履歴 | GET /api/batches |
| download_zengin | 出力履歴の「ダウンロード」 | GET /api/batches/N/file |

CLIのほかの引数は `pnpm -s cli --help` と `pnpm -s cli コマンド --help` で確認できます。APIは画面と同じサーバーが返し、画面と同じく、設定した原本フォルダの中だけを対象にします。

APIを直接使う場合、POST と PUT には X-Invoice-Request: 1 のヘッダーを付けます。主な本文は次の形です。

| API | JSONの本文 |
|---|---|
| POST /api/source/files | folder に設定中の原本フォルダ、path にPDFまたはフォルダ。空文字は全体 |
| POST /api/import | folder、照合で得た path と digest、mode は manual・ai・json。ai は provider に設定中の送信先、json は extracted にJSONの文字列。独自スキーマは schema に文字列で指定 |
| POST /api/compare | ids と providers の配列、configured に設定中の送信先、confirmed に true。送信先の名前は GET /api/providers の値 |
| PUT /api/invoices/N | revision、data、amount、memo、approve。請求先は data.recipient の会社名で照合 |
| POST /api/invoices/N/status | revision と status。status は draft・approved・exported・paid。approved には確認の完了と同じ検査がある |
| POST /api/clients | name、aliases の配列、sender。sender は client_code・name_kana・bank_code・branch_code・account_type・account_number の文字列で、未設定なら null |
| PUT /api/clients/N | POST /api/clients の3項目と revision |
| POST /api/batches/preview | items に請求書の id と revision の配列、client_id、client_revision、sender、transfer_date |
| POST /api/batches | preview の項目に confirmed の true を加える。過去に出力した請求書を含むなら allow_reexport の true も必要 |

- GET /api/invoices は、登録済みの請求先を clients に、請求書ごとの現在の宛名と割り当てを recipient・client_id・client_name に返します。未分類の client_id は null です。can_restore_exported が true の支払い済みだけ、exported に戻せます。取り込み時の宛名は、GET /api/invoices/N の extracted に残ります。
- 全銀の preview が返す reexport_count は、過去に出力した請求書の件数です。GET /api/batches の history には、出力ごとの client_id・client_name と、出力時点の請求書（id・issuer・invoice_number・filename・amount）の一覧 invoices が入ります。
- revision と client_revision には取得した値を指定します。古い値は409で断るため、取得し直して内容を確認してください。sender が請求先の設定と違う場合、ほかの会社や未分類の請求書を含む場合、依頼人が未設定の場合は400です。
- 要求は、このサーバーが配信した画面か、同じPCの curl などからだけ受け付けます。画面を開いたまま台帳や送信先の設定を変えた場合は、古い画面からの操作を断ります。POST /api/invoices/N/compare は設定中の1社だけに送信します。
- 任意のコマンドを実行する機能や、ログイン情報・APIキーを返す機能はありません。応答はブラウザに保存させません。

## 以前の版からの移行

Python版の台帳は、変換せずにそのまま使えます。台帳、`.env`、原本、`exports/` は、今の場所に置いたまま進めます。

1. 以前の版の画面とCLI、MCPを使っているAIクライアントを、すべて終了します。
2. 台帳を複製します。`INVOICE_DB` で場所を変えている場合は、そのファイルを複製します。

   ```sh
   cp -p .local/invoices.sqlite3 .local/invoices-backup.sqlite3
   ```

3. [導入と起動](#導入と起動)の手順で起動し、請求書と出力履歴を確かめます。
4. MCPの登録を[新しいコマンド](#mcpでの接続)に替えます。CLIのコマンド名と引数は以前と同じで、`pnpm -s cli` に続けて指定します。

- 検査だけを済ませ、全銀ファイルを作っていない振込は、新しい版で検査からやり直します。以前の preview_id は引き継ぎません。
- 作成済みのファイルは、出力履歴か download_zengin で再取得します。再出力する必要はありません。
- 複製した台帳に戻すときも、先にすべてのプロセスを終了します。複製より後の確認と出力の記録は失われ、同じ請求書をもう一度出力できる状態に戻ります。その間のファイルを銀行に渡していないか、先に確かめてください。
- `ANTIGRAVITY_MODE=sdk` は、Antigravity SDK を通さず、Google Vertex AI に直接送信する方式に変わりました。必要な設定は同じですが、同じモデルでも読取結果が変わることがあります。
- 標準スキーマは見直し不要です。独自スキーマは、移行する前に確認してください。参照先のない `$ref` や、`a++` のようなPythonだけの正規表現があると使えず、そのスキーマで取り込んだ請求書も保存できません。
- 保存できる整数は、JavaScriptで正確に扱える ±9,007,199,254,740,991 の範囲です。`1000.0` のような値は1000として扱います。

### 請求先ごとの管理になる前の台帳

顧客マスターや依頼人を請求先ごとに分ける前の台帳は、最初に開いたときに一度だけ移行します。`list` などの確認だけのコマンドや、MCPサーバーの起動でも移行します。移行した台帳は以前の版では正しく使えないため、必ず先に複製してください。

- 宛名のある請求書がすべて同じ1社なら、その会社を登録し、顧客マスター、依頼人、出力履歴を引き継ぎます。宛名が空欄の請求書は未分類にします。
- 依頼人は、通常台帳では `.env` の ZENGIN_CLIENT_CODE から ZENGIN_ACCOUNT_NUMBER までの6項目、検証用台帳では仮の値を引き継ぎます。6項目を使うのはこのときだけです。空欄や不備があれば引き継がないため、設定で登録してください。
- 宛名が2社以上の場合と、すべて空欄の場合は、会社を登録せず全件を未分類にします。以前の顧客マスターは台帳に残りますが、照合には使いません。設定で会社と依頼人を登録し、会社ごとにCSVを読み込んでください。
- 未分類になった確認済みの請求書は、要確認に戻ります。それ以外の状態と出力履歴は変わりません。会社名か別名を登録すると、宛名が一致する未分類の請求書を自動で割り当てます。
- 台帳にページ画像を保存していた請求書は、同じPDFを取り込むと原本に紐付き、その請求書の画像だけを台帳から削除します。紐付ける前も画像は表示できますが、確認の完了と全銀出力には原本が必要です。

## 構成と開発

```mermaid
flowchart LR
  web["apps/web<br/>画面とAPI"] --> core
  cli["apps/cli"] --> core
  mcp["apps/mcp"] --> core
  core["packages/core<br/>取り込み・照合・検査"]
  core --> db["packages/db"] --> ledger[("台帳（SQLite）")]
  core --> pdf["packages/pdf"] --> source["原本PDF"]
  core --> zengin["packages/zengin<br/>全銀形式"]
  core --> ai["packages/ai"] --> service["設定したAI"]
```

- pnpm workspace のモノレポで、TypeScriptのまま実行します。ビルドするのは画面（Next.js）だけです。
- 型、入力の検査、口座の照合は `packages/schemas` に置き、全体で共用します。画面に送るコードから使える共通処理は `@invoice/schemas` と `@invoice/core/list` だけで、lintで確かめます。
- 画面の部品には [shadcn/ui](apps/web/components/ui) と、Dice UI の [Data Grid](apps/web/components/data-grid) を使います。ライセンスは各フォルダにあります。画面の方針は [DESIGN.md](DESIGN.md) にまとめています。

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
```

テストは架空のPDFと一時台帳を使い、外部のAIや銀行には接続しません。書式は `pnpm format` で直せます。

## スキルとスキーマ

`.agents/skills` にあり、`.claude/skills` は同じ内容へのリンクです。外部のスキルのライセンスは、各フォルダにあります。

| スキル | 用途 |
|---|---|
| [invoice-structure](.agents/skills/invoice-structure/SKILL.md) | 読み取り用のAIに渡す抽出手順と[標準JSON Schema](.agents/skills/invoice-structure/references/invoice.schema.json) |
| [zengin-transfer](.agents/skills/zengin-transfer/SKILL.md) | AIエージェントが、請求書の一覧から全銀ファイルの保存と再取得までを進める手順 |
| [impeccable](.agents/skills/impeccable/SKILL.md) | 画面の改善に使う開発用のスキル。[公式の 4.13.21](https://github.com/pbakaus/impeccable/releases/tag/skill-v4.13.21) |
| [pdf](.agents/skills/pdf/SKILL.md)、[skill-creator](.agents/skills/skill-creator/SKILL.md) | PDFの処理とスキルの作成に使う開発用のスキル。[Anthropicの公開版](https://github.com/anthropics/skills/tree/719bc4d770751e89b8937629f83a2f87bcdef070/skills) |

標準スキーマでは、請求元・請求先、番号、日付、金額、振込先、明細、税率別内訳、確認事項を保存します。項目を増やすときは、標準スキーマを複製して書き足します。通常台帳の既定にするなら `.env` の `INVOICE_SCHEMA`、1回だけならCLIの `--schema ./schema.json` か取り込み画面の「抽出項目の設定」で指定します。スキーマは請求書ごとに保存します。

ルートは object、参照は同じファイルの中だけにし、空欄は null、明細と税率別内訳は空配列を許してください。標準のキーと型を残すと、編集・照合・全銀出力をそのまま使えます。各AIが扱えるJSON Schemaの範囲には差があります。

## データの保存

台帳には、原本フォルダ、原本の絶対パスと照合用ハッシュ、ページ数、スキーマ、取込値、編集値、AIの比較結果、請求先の設定、顧客マスター、状態、全銀ファイルと出力時点の記録を保存します。PDFとページ画像は保存せず、表示のたびに原本から描画します。AIで読み取る間だけページ画像を一時フォルダに書き出し、終わると削除します。CLIとMCPで作成・再取得した全銀ファイルは、`exports/` にも残ります。

台帳の暗号化、複数利用者の認証、承認者の分離、完全な監査ログは未実装です。個人の端末で使うもので、サーバーは127.0.0.1だけで待ち受けます。ネットワークには公開しないでください。実データのCSV、JSON、全銀ファイルは、`.local/` などアクセスを制限した場所で扱ってください。
