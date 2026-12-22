# タヌキのベタクル Tauri 3.2.75 ベータ2

初回導入用exeに加え、3.2.72ベータ3・4向けのアプリ内更新ZIPを配布します。ベータ1で更新候補に出ない問題に対応しました。[変更内容](docs/release-tauri-3.2.75-beta2.md)。

# タヌキのベタクル Tauri 3.2.75 ベータ1

タヌキ丼β32と通常版3.2.75に対応するRust版です。NGワードのひらがな読み判定、インタビュアー録音の保持、ダイイングボイスの距離減衰・霊界再生を反映しました。[変更・検証範囲](docs/build-tauri-3.2.75-beta1.md)。

# タヌキのベタクル Tauri 3.2.70 ベータ1

- 共有モデル（Silero VAD＋SenseVoice）を変身・NGワード・ボイスストーンに共通で使用します。PCは各自、Web・モバイル分はPCホストが認識します。
- 詳細設定の音声認識カード、更新ボタン、問い合わせ、ユーザーBAN管理を通常版に揃えました。
- デバッグ認証の再試行・エラー表示と、定期更新でスクロール位置が戻る問題を修正しました。
- タヌキ丼未検出時はモデルを起動しません。Visual C++ v14 Redistributable（x64）が不足している場合は公式ページを案内します。

基準ソースは通常版v3.2.70、4c01d7d9c2b772b48ee5fa40a8102149fbe26e81です。共有モデル導入済みの場合は再導入不要です。Web・モバイル3.68、タヌキ丼β24に対応します。

既存のCargoキャッシュとリソースを再利用し、npm exec -- tauri buildでインストーラーを生成します。node scripts/verify-tauri-installer.mjsで内容・チェックサム・版番号を検証します。物理マイクと多人数の実試合は未確認です。

## 以前の記録

# タヌキのベタクル Tauri 3.2.66 ベータ4

日本語音声認識モデルの読み込み失敗、ロビー退出時のプレイヤー読み取りエラー、プルダウンの文字が見えない問題を修正しました。[ビルド手順](docs/build-tauri-3.2.66-beta4.md)。

# タヌキのベタクル Tauri 3.2.66 ベータ3

NoSアドオンへ送る互換バージョンが3.2.62に固定され、3.2.66でも更新案内が表示される問題を修正しました。統合通信とローカル・ホスト中継の旧UDP通信は、実際のビルドから共通の互換バージョンを取得します。[ビルド手順](docs/build-tauri-3.2.66-beta3.md)。

## 3.2.66 ベータ1からの機能

タヌキ丼β20のbitキャラクターに対応しました。2〜64bit風の6段階の音声加工をRust側で処理し、会議・死亡・切断・最終段階では通常音声へ戻します。録音と音声認識には元音声を使用します。Electron3.2.66を互換性の基準とし、Web・モバイル3.63へ段階情報を転送します。[今回のビルド手順](docs/build-tauri-3.2.66-beta1.md)。

# タヌキのベタクル Tauri 3.2.65 ベータ1

試合終了時の色データ欠落でOBSオーバーレイが停止する問題を修正しました。[ビルド手順](docs/build-tauri-3.2.65-beta1.md)と[機能・検証記録](docs/tauri-beta.md)を参照してください。

# タヌキのベタクル

タヌキ丼0.1.0-β19の新役職・設定に対応しました。通常版・Lite版の両方が対象です。

- 「クローン」の10秒録音、移動する分身からのループ再生、発話表示の偽装オン／オフに対応。
- 「オウムトレーナー」の録音・最新5件の保存・ランダム再生と、録音秒数の設定に対応。
- 「壁に耳あり」の設置地点からの音声と壁越しの聞き取りに対応。
- 「ボイスストーン」の単語認識と、「リミットスピーチ」のミュートに対応。
- Web・モバイル版3.60と.NET版3.2.64-net-beta.1にも同じ役職状態を連携します。公開済みのNoS・UchuAddonの修正は維持しています。

型チェック・ネスト深さ、合成音声の録音／再生、実TCP・UDP・WSSの連携と既存機能の回帰テストを確認しました。物理マイクと複数人での聴感は未確認です。



タヌキのベタクルは、Among Us 向け近接ボイスチャットアプリ [BetterCrewLink](https://github.com/OhMyGuus/BetterCrewLink) をベースに、日本語環境で使いやすいよう調整している非公式フォークです。

元プロジェクトは [CrewLink](https://github.com/ottomated/CrewLink) のフォークで、このリポジトリもその流れを引き継いでいます。Among Us、Innersloth、CrewLink、BetterCrewLink の公式プロジェクトとは別の非公式版です。

## このフォークについて

Windows x64向けのTauriベータ版も開発しています。起動・ビルド方法と制限は [Tauriベータ版](docs/tauri-beta.md) を参照してください。

- 日本語 UI / 日本語説明を中心に調整しています。
- BetterCrewLink の機能をベースにしつつ、国内プレイヤー向けの使いやすさを優先しています。
- キノコカオスやカモフラージュ系の状態に合わせたボイスエフェクト調整を追加しています。
- Windows での利用とビルドを主な対象にしています。

## 主な機能

- Among Us の位置情報に連動した近接ボイスチャット
- 死亡者、インポスター、会議中などの状態に応じた音声制御
- オーバーレイ表示
- マイク / スピーカー選択
- マイク音量、感度、ノイズ抑制、エコーキャンセル設定
- プレイヤーごとの音量調整
- ロビー設定の同期
- キノコカオス / カモフラージュ時のボイスエフェクト(未テストのため、動作確認お願いします！バグがあれば報告をお願いします！)
- ボイスエフェクト強度の調整とテスト再生
- MOD使用時の追加役職ごとの音声制御

## ダウンロード

配布版を使う場合は、このフォークの Releases から最新版をダウンロードしてください。

[Releases](https://github.com/kuretoshi/TanukiBCL/releases)

Windows では `TanukiBCL-Setup-x.x.x.exe` を実行してインストールします。Among Us の状態を読むためにプロセスへアクセスするため、環境によってはセキュリティソフトの警告が出る場合があります。

## 使い方

1. タヌキのベタクル を起動します。
2. Among Us を起動します。
3. 同じロビーにいる参加者も タヌキのベタクル を起動します。
4. 必要に応じてマイク、スピーカー、音量、ボイスエフェクトを設定します。

全員が同じボイスサーバーを使っている必要があります。接続できない場合は、設定のサーバー URL やネットワーク状態を確認してください。

## ボイスエフェクト

このフォークでは、キノコカオスやカモフラージュ系の状態に合わせて声にエフェクトをかけられます。

設定画面の `ボイスエフェクトの強さ` で効果量を調整できます。`ボイスエフェクトテスト` を使うと、実際にどのように聞こえるか確認できます。

## アップデート

設定画面の「アップデート」で「アップデートを確認」を押します。更新があれば「最新バージョンv…」が表示され、「アップデート開始」が有効になります。更新がなければ「最新バージョンです」と表示します。更新は開始ボタンを押した場合だけ行い、ダウンロード完了後にアプリを終了してインストールします。時間経過や通常のアプリ終了による自動インストールは行いません。

Lite版の「ロビー設定」は「現在のロビー」の表示のみで、「自分の設定」は表示しません。

## 不具合報告

アプリ下部の問い合わせボタンから、専用ウィンドウで件名・本文・添付ファイルを入力できます。アプリを起動したまま問い合わせウィンドウを閉じて開き直しても、入力途中の内容は保持されます。

3.2.26以降、送信先のDiscord Webhook URLはアプリに同梱せず、[サーバー側の中継API](server/debug-auth/README.md)で管理します。本家版と.NET版の送信先は別々に設定できます。

こちらのDiscordサーバーに報告をお願いします。
https://discord.gg/cUX5KUkZPD

## ご支援

開発を応援していただけると励みになります！
よろしくお願いします！

https://ko-fi.com/kuretoshi

## 開発

### 必要なもの

- Windows 64bit
- Node.js 24.13.0（`.node-version` に記載）と付属のnpm
- Git

3.2.0ではElectron 43、React 19、MUI 9、Vite、ES Modulesへ移行しました。依存は`package-lock.json`で固定しています。

### セットアップと確認

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run test:upstream
npm.cmd run verify:esm
```

Windows用ネイティブ依存のビルド補正は`vendor`に収録しています。通常の依存取得・64bitビルドにVisual StudioやSSH鍵は不要です。由来と再構築手順は[ネイティブ依存の説明](vendor/README.md)を参照してください。

PowerShellの実行ポリシーで`npm`が止まる場合は、上記のように`npm.cmd`を使用します。

### 開発起動

```powershell
npm.cmd run dev
```

Lite版の開発起動では、現在のPowerShellで`$env:BETTERCREWLINK_LITE = '1'`を設定してから実行します。通常版へ戻すときはこの環境変数を削除します。

3.2.1では、設定の「詳細設定」→「デバッグ情報を開く」で開発者用パスワードを入力すると、リアルタイム一覧・ゲーム状態・音声接続・ログを別ウィンドウで確認できます。役職は現在の読み取り処理が判定できる情報を表示します（ミニ・ジャンボの判定は停止中）。開発起動ではデバッグ指定時に自動表示しますが、配布版は認証が必要です。

開発者用パスワードは、ビルド前に次のコマンドで設定します。確認を含め2回入力します。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/set-debug-password.ps1
```

照合用ハッシュをGit管理対象外の`.tools/debug-password.json`に保存します。通常版・Lite版に適用するには、その後アプリと両インストーラーを再ビルドしてください。未設定では認証できません。これはローカルアプリの操作制限であり、アプリ自体を改変する利用者まで防ぐものではありません。

### Windows 64bitビルド

```powershell
npm.cmd run build
.\node_modules\.bin\electron-builder.cmd --win --x64 --publish never
.\node_modules\.bin\electron-builder.cmd --win --x64 --config electron-builder-lite.yml --publish never
```

- 通常版: `dist/TanukiBCL-Setup-3.2.2.exe`
- Lite版: `dist-lite/TanukiBCLLite-Setup-3.2.2.exe`

N-API対応の検証済みビルドを使うため、配布設定の`npmRebuild`は無効です。ネイティブ依存を変更した場合は、NodeとElectronの両方で読み込みとメモリ読み取りを再検証してください。今回の配布確認対象はWindows x64です。


## デバッグ確認担当者のパスワード追加

3.2.9の配布版は招待コード方式です。管理者がPiでコードを発行し、担当者に [登録ページ](https://debug-auth.kuretoshi.work/debug-register) とコードを渡します。担当者が自分で設定したパスワードでデバッグ画面を開けます。コードは1回限り・標準72時間有効です。発行・無効化の手順は [server/debug-auth/README.md](server/debug-auth/README.md) を参照してください。

以下はビルド時に `TANUKI_DEBUG_AUTH_URL` を明示的に空文字へ設定した、ローカル認証版の手順です。

開発者は [scripts/add-debug-password.cmd](scripts/add-debug-password.cmd) をダブルクリックして、担当者名と新しいパスワードを2回入力できます。ターミナルでは `npm run debug:password:add` でも起動できます。既存のパスワードは残り、最大16個まで追加できます。

設定はGit管理外の `.tools/debug-password.json` にソルトとハッシュで保存されます。追加後、通常版とLite版を再ビルドして配布してください。確認担当者は配布されたパスワードを設定画面のデバッグ認証で入力して開きます。配布済みアプリには再ビルド前の追加は反映されません。

従来の `scripts/set-debug-password.ps1` を `-Add` なしで実行すると、既存の全パスワードを1個の新しいパスワードに置き換えます。

通常のビルドは公開済みのHTTPS認証APIを使用します。ビルド時に `TANUKI_DEBUG_AUTH_URL` を指定すると接続先を変更できます。このモードではローカルパスワードを組み込まず、通信失敗時にもローカル認証へ切り替えません。

## 貢献

不具合修正、翻訳改善、日本語表現の調整、機能改善の Pull Request を歓迎します。

大きな変更を入れる場合は、先に Issue などで方針を相談してもらえると助かります。

## 元プロジェクト

このリポジトリは以下のプロジェクトをベースにしています。

- [OhMyGuus/BetterCrewLink](https://github.com/OhMyGuus/BetterCrewLink)
- [ottomated/CrewLink](https://github.com/ottomated/CrewLink)

元プロジェクトの開発者、コントリビューター、翻訳者の皆さまに感謝します。

## ライセンス

このプロジェクトは GNU General Public License v3.0 のもとで配布されています。詳細は [LICENSE](LICENSE) を確認してください。

## 免責

この mod は Among Us または Innersloth LLC とは関係ありません。内容は Innersloth LLC によって承認、支援、提供されたものではありません。Among Us に関する権利は Innersloth LLC に帰属します。

## クレジットとリソース

敬称略

### SpecialThanks

アイコンイラスト、Lite版クルーメイトスキンデザイン、宣伝、多方面からのバグ報告
- セオノ

NoS対応
- あつ

デバッグ対応
- まっすー

### 対応MOD
- [SuperNewRoles](https://github.com/SuperNewRoles)
- [Nebula on the Ship](https://github.com/Dolly1016/Nebula)
