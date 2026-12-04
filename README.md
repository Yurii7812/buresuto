# buresuto(ブレスト)

アプリ名は BURESUTO、起動コマンドは `buresuto`。旧名で保存した設定やボードはそのまま開けます。

「ページが一つだけ」の無限キャンバスに考えを書き散らし、散らかったら束ねてグループにする、デスクトップのノートアプリ。仕様は [SPEC.md](SPEC.md)。

- Electron + TypeScript。Linux で作っている。Windows・Mac 用のファイルも作る(2026-11-28 から。自分用で署名なし)。
- 開いたフォルダに、1 ノード = 1 つの `.md`(frontmatter 付きの Markdown)で保存する。

## 網目状の文章の例

「読んだことを、次の考えにつなげたい」を出発点に、読書メモ・自分の経験・反対の意見を短い文章で並べ、関係のある文章同士を線でつないだ例です。一つの文章から複数の文章へつながり、枝分かれした先の文章同士にもつながりを持たせられます。

![BURESUTO の実画面。読書から考えを育てる9つの短い文章を、枝分かれや横断する線で網目状につないだ使用例](docs/images/networked-writing-example.png)

*サンプルの文章を実際のアプリに配置したスクリーンショットです。*

## 入れる(1 行で)

**コマンドを 1 回コピーして、1 回貼り付けるだけ**(Gnosis・YuriiNote と同じ)。

| OS | 貼り付けるもの |
| --- | --- |
| **Linux・macOS**(ターミナル) | `curl -fsSL https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.sh \| sh` |
| **Windows 10 / 11**(PowerShell) | `irm https://raw.githubusercontent.com/Yurii7812/buresuto/main/install/bootstrap.ps1 \| iex` |

- Linux: git と Node.js が無ければ用意して、作業フォルダ(`~/.local/share/buresuto`)を取ってきて組み立てる。起動は `buresuto`(メニューにも出る)、更新は `buresuto --update`。
- Mac: Releases のいちばん新しい完成品を「アプリケーション」に入れる(警告は出ない)。新しい版が出たら同じ 1 行をもう一度。
- Windows: Releases のいちばん新しい完成品を入れる(警告は出ない)。そのあとは自動で更新する。
- 共有ボードに入るだけなら、アプリは要らない(招待をブラウザで開く)。

## 入れる(配布ファイル)

ターミナルを使わないなら、ファイルを落としてダブルクリックでもよい。

[Releases](https://github.com/Yurii7812/buresuto/releases) から、使う OS のファイルを落とす。

| OS | ファイル | 入れ方 |
|---|---|---|
| Linux | `BURESUTO-版.AppImage` | 実行できるようにして(`chmod +x`)ダブルクリック。新しい版が出ると自動で落とし、知らせてくれる |
| Linux(Debian・Ubuntu) | `buresuto_版_amd64.deb` | `sudo apt install ./buresuto_版_amd64.deb` |
| Windows | `BURESUTO-Setup-版.exe` | ダブルクリック。署名が無いので「Windows によって PC が保護されました」が出たら「詳細情報 → 実行」。自動更新あり |
| Mac | M1 以降は `BURESUTO-版-arm64.dmg`、Intel は `BURESUTO-版.dmg` | 開いてアプリケーションへ。署名が無いので、最初だけ右クリック →「開く」。自動更新は無い(新しい版を手で入れ替える) |

紙PKM(スキャンした紙のノートの取り込み)は、ImageMagick(`magick`)と poppler(`pdftoppm`)と OCR の道具を使う。Windows・Mac で使うときは、それらを別に入れる必要がある。

新しい版を出すには、`package.json` の version を上げてタグを push する(`git tag v0.2.0 && git push origin v0.2.0`)。GitHub Actions が 3 つの OS のファイルを作って Releases に置く。手元で作るなら `npm run dist`(`release/` にできる)。

## 動かす(作業フォルダから)

```sh
npm install
npm start          # まとめてから起動
sh install/linux.sh   # ランチャー(アプリの検索)から「buresuto」、端末から「buresuto」で起動できるようにする
```

`install/linux.sh` は `~/.local/bin/buresuto`(この作業フォルダの `install/buresuto.sh` へのリンク)と `buresuto.desktop` を入れる(前の名前の `thinkdraw` は消す)。設定は `~/.config/buresuto/`(前の `~/.config/thinkdraw/` は最初の起動で写す。前のフォルダはそのまま残る)。起動のたびに作業フォルダをまとめ直すので、変更はすぐ効く。

更新するには `buresuto --update`(作業フォルダで `git pull --ff-only` と `npm install` をしてから起動する)。

## 共有ボードとブラウザ

- アプリで「共有」を始めるか、招待を貼って参加すると、共有ボードが専用タブで開く。他のタブに切り替えても接続は続く。閉じると、自分のホームにボードのコピーが入る。開いた人が閉じると全員の共有が終わる。
- 参加するだけなら、受け取った招待リンクをブラウザで開く。書き出した `.canvas` をアプリのボードへドロップすると、位置・接続線・色・ペンを持ち帰れる。`.md` の場合は本文をコピーして Ctrl+Q で貼る。
- 招待なしでブラウザ版を開くと個人ボードになる。新しく書いた内容はそのブラウザに保存される。個人ボードを配布する場合は、`npm run build` で生成される `dist/web/` を GitHub Pages などの静的ホスティングに置ける。各自のボードをサーバーに保存する必要はない。
- 同時編集の中継は、共有を始めた人のアプリが担当する。同じ LAN の参加者は LAN 招待を使え、外から参加するための一時リンクには `cloudflared` が必要。

アプリは「設定 → 言語」、ブラウザ版は参加前の画面または個人ボードから日本語と英語を切り替えられる。

## 試験

```sh
npm test           # 単体の試験(一時ディレクトリの vault だけを使う)
npm run test:e2e   # 画面の試験(本物の Electron を xvfb-run の上で起動。一時ディレクトリの vault)
npm run typecheck
```

## 構成

| 場所 | 中身 |
|---|---|
| `src/core/` | データモデル・frontmatter の読み書き・索引・操作の意味・元に戻す・グラフの配置・スプレッドの配置(画面に依存しない) |
| `src/main/` | Electron の main・preload・フォルダの読み書き(一時ファイル → リネーム)・ファイル監視 |
| `src/renderer/` | 画面(キャンバス・本文のポップアップ・検索・グラフ・タロット)。UI の文字は `strings.ts` にまとめてある |
| `src/decks/` | デッキ(いまはタロットのみ)。デッキごとにカード定義・意味・スプレッドを持つ |
| `assets/decks/tarot/` | カードの画像(出所は [docs/CREDITS.md](docs/CREDITS.md)) |
| `docs/DECISIONS.md` | SPEC に無い細部で、実装のときに決めたこと |

### Linux: リリースを待たずに開発版を更新する
- `buresuto --update-dev`: main のコミットIDで更新を判定し、GitHub CI の test / test-windows が成功したコミットだけを取得。ローカルでも型検査・単体試験・ビルドを行い、バックアップ・正常終了・起動確認・失敗時の旧版復帰は通常更新と同じ。release の全OSビルド・公開は不要。
- `buresuto --update`: 安定版へ切り替える（古いバージョンへのダウングレードはしない）。開発版使用中は常駐の安定版監視が勝手に上書きしない。
- 既存の管理インストールでは、初回のみ検査済みのソースから `sh install/enable-dev-update.sh` を実行する。自動更新サービスが動いている場合は更新処理がないことを確認し、停止してから実行する。元ランチャーは .before-dev に保存される。
