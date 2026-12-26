# Steam Deck 版

Steam Deck のゲームモードで Among Us を起動すると、タヌキのベタクルがバックグラウンドで待機します。ゲームを終了するとベタクルも終了します。

## 初回設定

1. デスクトップモードで `TanukiBCL-SteamDeck-*.tar.gz` を展開します。以下では、展開したフォルダーを `/home/deck/Applications/TanukiBCL` に置く例を使います。
2. フォルダー内の `TanukiBCL` を開きます。歯車からマイク・スピーカー・ボイスサーバーを設定し、音声モードで「常に有効」を選びます。設定後はベタクルを閉じます。
3. Steam ライブラリで Among Us の「プロパティ」→「一般」→「起動オプション」に以下を入力します。パスは実際の展開先に合わせます。

   ```sh
   "/home/deck/Applications/TanukiBCL/TanukiBCL" --steam-deck -- %command%
   ```

4. ゲームモードに戻り、Among Us の「プレイ」から起動します。通話相手も同じボイスサーバーを選び、Among Us で同じロビーに入ります。

起動オプションの行を削除すると、Steam から通常どおり Among Us を起動できます。

## NoS・SNR

Steam 版 Among Us のコピーを `~/Applications/AmongUs NoS` と `~/Applications/AmongUs SNR` に用意し、それぞれに対応する Windows 用 MOD パッケージを展開します。Steam の非 Steam ゲームとして `TanukiBCL` を **AmongUs NoS** と **AmongUs SNR** の名前で登録し、起動オプションに NoS は `--launch-deck-mod nos`、SNR は `--launch-deck-mod snr` を入力します。Steam 版 Among Us に初回設定の起動オプションも登録しておきます。

NoS の初回起動前に、Among Us の Proton プレフィックス（Steam AppID `945360`）へ Windows x64 用の [.NET Runtime 8](https://dotnet.microsoft.com/download/dotnet/8.0) をインストールします。

どちらの MOD も、選んだコピーを Steam から起動し、バックグラウンドでベタクルを起動します。Steam ライブラリの通常の Among Us からはバニラ版が起動します。

SNR 3.3.0.8 は Proton 11.0-3 と Proton Experimental の標準構成で、起動時にエラー `0x80090029` が発生しました。Steam Deck では、Wine 11.23 の `ncrypt.dll` と `bcrypt.dll` を組み込んだ Proton 11.0-3 で起動を確認しました。SNR 用の `.proton-tool/proton` を `~/Applications/AmongUs SNR` に用意すると、SNR 起動時にその Proton と `.proton-snr` プレフィックスを使います。検証には [Wine 11.23 の x86-64 WoW64 ビルド](https://github.com/Kron4ek/Wine-Builds/releases/tag/11.23) を使いました。

## ゲーム中の通話操作

オーバーレイは、起動したMODのフォルダーから衣装を読み込みます。NoSはMoreCosmicとアドオンZIP、SNRは個別の画像と衣装バンドルに対応します。SNRの2つ目の帽子・バイザーはProton経由で取得するため、着替えてから反映まで数秒かかる場合があります。

Decky Loader 4.0 で `TanukiBCL-Decky-*.zip` をインストールすると、Among Us を開いたまま **… → Decky（プラグのアイコン）→ タヌキのベタクル** で操作できます。ZIP は Decky の設定で開発者モードを有効にし、開発者ページの ZIP インストールから選択できます。

- **更新**でボイスサーバーに再接続します。
- **ミュート**でマイクを切り替えます。ミュート中は「ミュート解除」と表示します。
- ラジオを使えるインポスターには **インポスターラジオ（長押し）** が表示されます。A ボタンまたはタッチで押している間だけ送信します。会議中も同じ操作です。
- **プレイヤー別音量**で、同じロビーにいる相手の音量を 0〜200% の範囲で調整したり、個別にミュートしたりできます。設定は自分のベタクルに保存されます。
- **設定**で再生音量、通話表示の位置、発話中だけ表示するかを変更できます。表示位置は設定画面内の一覧から選べます。
- **設定 → ボイスエフェクト設定**で、ボイスエフェクトと SNR の突き落とし時の残響の強さを調整できます。ホストはロビーでボイスエフェクトを切り替えられます。
- **設定 → 共有モデルで認識する**で、タヌキ丼を導入した NoS の音声認識を SenseVoice と日本語 Vosk の間で切り替えます。共有モデルは Steam Deck のデスクトップモードで `python3 scripts/prepare-local-speech.py --steam-deck` を実行すると導入できます。
- 3.2.80以降、対応する共有モデルにはタヌキ丼の変身・NGワード・ボイスストーン用に日本語の追加学習データを自動適用します。モデル本体の再取得は不要です。
- **設定 → 音声認識の辞書**で単語と読み方を登録できます。ホストが登録した辞書を NoS のロビーで共有します。
- **設定**の「カスタムサーバーURL」に接続先を入力し、「保存して接続」を押すと切り替わります。保存した接続先や既定のサーバーは「ボイスサーバー」から選べます。

Steam ボタンのウィンドウ切り替えからも「タヌキのベタクル」を操作できます。

## Decky からアップデート

1. **… → Decky → タヌキのベタクル → 設定 → アプリのアップデート**を開きます。
2. **アップデートを確認**を押すと、公開版と、入っている本体・プラグインのバージョンを確認できます。同じバージョンで再配布した場合は、改訂番号で更新を判定します。
3. 本体を更新する場合は Among Us とベタクルを終了し、**本体をアップデート**を押します。Steam の起動オプションとショートカットは同じパスを使い続けられます。
4. プラグインを更新する場合は **Deckyプラグインをアップデート**を押し、Decky の確認画面で更新を確定します。

初回は本体をホームフォルダー内に展開して、一度起動してください。旧版を複数展開している場合は、更新機能のある本体を一度起動すると、以後その場所を使います。設定や辞書、共有音声認識モデルのデータは更新後も引き継ぎます。

## 動作環境

- SteamOS x86_64、Steam 版 Among Us を Proton で起動する構成です。バニラと NoS の基本の近接通話に対応します。SNR は、追加色を使うプレイヤーがいる非公開ロビーで Deck と別端末の双方向通話を確認しました。Windows 用の NoS／SNR 役職読み取り機能は、この構成では利用できません。
- ゲームモードでは、ベタクルの設定で「オーバーレイ」を有効にすると Among Us 上に表示します。表示されない場合は Steam のパフォーマンスオーバーレイをレベル 0 にしてください。グローバル PTT／ミュートキーはゲームモードで無効です。
- ゲームを読み取れない場合は `~/.config/bettercrewlinkkai/logs/debug.log` の `Steam Deck game reader` を確認してください。

## ビルド

`npm ci` の後、`npm run dist:steam-deck` で本体アーカイブ、`npm run dist:decky` でプラグインの ZIP を `dist-steam-deck/` に生成します。本体のビルドには .NET 8 SDK が必要です。

公開時は `package.json`、`steam-deck/decky/package.json`、`steam-deck/release.json` のバージョンを揃えます。同じバージョンで再公開する際は `steam-deck/release.json` の改訂番号を上げます。GitHub の `steam-deck-v<バージョン>.<改訂番号>` タグで Steam Deck 向けリリースを作成し、生成された本体とプラグインの両方を添付してプレリリースとして公開します。

両方の公開ファイルを確認したら、同じビルド出力がある状態で `node scripts/write-steam-deck-update.mjs` を実行します。生成された `steam-deck/update.json` を `codex/steam-deck-release` ブランチに公開すると、Decky の「アップデートを確認」に反映されます。
