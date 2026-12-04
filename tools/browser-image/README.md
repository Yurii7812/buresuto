# BURESUTO ブラウザ原画質保存（試作・Linux/Brave/Chrome/Chromium）

ChatGPTの通常のダウンロードが利用可能な画像に限定した、ユーザーの許可によるローカル取り込み。コネクタの拒否を無効化しない。非公開API、Cookie、内部画像URL、プレビュー画像の取得は行わない。ブラウザが通常のダウンロード操作を拒否する場合は停止する。

## 初回のみ
1. BURESUTOのAI接続を有効化し、専用ボード「ブラウザ画像保存キュー」を作成する。
2. `python3 tools/browser-image/install.py --queue <そのボードID>`
3. Braveで brave://extensions（Chrome/Chromiumでは chrome://extensions） を開き、デベロッパーモードから表示された extension フォルダを読み込む。権限を確認して承認する。
4. 以降の保存依頼では、対象のChatGPT会話がブラウザに開いていれば、追加のボタン操作をせず取り込むことを目指す。ChatGPTのUI、通常保存ボタンのアクセシビリティ、ダウンロードのreferrerが変わった場合や保存確認ダイアログが出た場合は動作しない。実機未検証。

## AIからの保存依頼
ユーザーが特定画像の保存を依頼した場合だけ、キューボードにタイトル BURESUTO_BROWSER_PENDING の note を追加。bodyはJSON:
```json
{"boardId":"destination-board-id","title":"画像のタイトル","conversation":"正確な会話タイトル","imageIndex":0,"imageCount":2,"bytes":123456,"sha256":"実際の原本から確認した64文字のSHA256"}
```
sourceUrl が正確に分かる場合のみ、ChatGPTの通常の会話URLを追加。imageIndexは表示されたアシスタント画像メッセージの0始まりの順序。imageCountは対象会話の画像メッセージ総数。推測で指定しない。実際のファイルのサイズとSHAが不明なら、この試作では保存できない。

拡張機能は開いている対象会話を1つだけ選び、対象画像に通常保存ボタンが1つだけあるときに限りクリックする。ブラウザが通常の保存を完了し、会話referrer・サイズが一致する場合のみネイティブホストに渡す。ホストは指定されたダウンロードフォルダ内の通常ファイルをSHA-256・サイズ・PNG/JPEG形式で検査し、ローカルMCPへアップロード、保管ファイルのハッシュを再確認してからボードに追加する。既存画像は削除しない。拡張のアイコンに待機・問題・完了状態を表示。原本が異なる場合は保存しない。

Braveは通常のDebianパッケージ版（Native Messaging登録先: `$XDG_CONFIG_HOME/BraveSoftware/Brave-Browser/NativeMessagingHosts`、未設定時は `~/.config`）を対象とします。Flatpak/Snap版は未検証です。

### 診断
拡張0.1.1以降は専用キューの BURESUTO_BROWSER_STATUS ノートへ固定の状態コードと時刻のみを記録する。ブラウザのタブURL、ファイル名、会話内容、認証情報は記録しない。接続状況が不明な場合、ローカル側は `python3 ~/.local/share/buresuto-browser/native_host.py --diagnose` で確認する。拡張機能の更新後は brave://extensions の再読み込みを一度実行する。診断成功は画像添付成功を意味しない。
