# 日本語の追加学習データ ja-v1

3.2.80からタヌキ丼の共有音声認識とWindows版のOBS字幕で共通の差分を使う。通常版・Lite版・Tauri版・.NET版・Steam Deck版の共有モデルが対象。SenseVoiceSmall INT8の66文字分の出力スコアを音声の特徴に応じて調整する。役職の判定条件と軽量モデルは従来どおり。

## 導入

対応する共有モデルがあればアプリが初回使用時に同梱のグラフを展開する。Pythonは不要。Windowsでは各版が同じ %LOCALAPPDATA%/TanukiBCL/ObsCaptions/ja-v1 を使う。Steam Deckでは XDG_DATA_HOME（既定は ~/.local/share）以下の同じ相対パスを使う。元の共有モデルとハードリンクを使うため、モデルの再取得は不要。未対応のモデル、ハードリンクを作成できない環境、破損したグラフでは従来の共有モデルを使用する。ハードリンク先を直接編集しないこと。

WindowsのOBS字幕設定で同時表示人数を1〜20人から選べる。初期値は3人で、新しい発話を優先する。

音声の区切りも見直した。約1.15秒で途中表示し、通常は約360ミリ秒の無音で確定する。3.5秒を超えたら120ミリ秒以上の間を優先して区切り、無休止の場合も約7.5秒で区切る。発話の入力をファイルに記録せず、配信中の自動学習も行わない。

## 学習と評価（2026-12-26）

- 学習用に作成したゲーム中の会話と日常会話312文を、Windowsの日本語音声2種類で合成した624件を使用。似た音の「したい」「お弁当」「釣り」「連れて行く」も含めた。
- 日本語のゲーム配信から画面に字幕が出ていた6区間を使用。字幕、再認識結果、前後の文脈を使って教師文を設定した。字幕のない区間は学習・評価から除外した。配信音声は配布しない。
- エンコーダーと元の出力層は固定。投影行列の差分をCTC損失と元の予測への正則化で学習した。対象はゲーム用語を構成する文字のうち学習例が一定数あるもの。実音声6件を各6回ずつ含め、検証用24件で15エポック中の採用時点を選んだ。
- 学習に含めていない区間を同じ音声で再認識し、「主体」が「死体」、「番面」が「盤面」に変わった。前者は音声キャプチャからローカルOBSブラウザソースの表示データまで確認。ここでの比較対象は配信のミックス音声を元モデルに再入力した結果。画面に出ていた各話者の個別認識とは入力が異なる。

| 同一PCMで比較した合成音声 | 元の全文一致 | 追加学習後 | 元の文字誤り | 追加学習後 |
| --- | ---: | ---: | ---: | ---: |
| 調整中に参照した50文×2条件 | 76/100 | 88/100 | 71/1298 | 30/1298 |
| 最後に確認した別の48文×2条件 | 67/96 | 79/96 | 71/1256 | 36/1256 |

最終確認は Microsoft Sayaka と Microsoft Ayumi を使用し、空白を除いた全文を比較した。文字誤りは編集距離の合計。文字誤り率は5.65%から2.87%に低下した。19件で改善し、誤り数の増加は0件。モデル読み込みを除くワーカーの処理時間中央値は164 msから166 msになった。合成音声とゲーム用語を多く含む試験であり、実配信の精度や遅延を示す数値には使えない。

依然として「吊れれている」のような余分な音、固有名詞や複数人の重なりでの誤りが残る。マイクを使った実配信確認は行っていない。

## 開発者向けの復元と再学習

Windows、同一NTFSボリューム上の既存の共有モデルと対応するワーカー、Python 3.12 を使用する。インストールのみの場合の依存は NumPy と ONNX。認識ワーカーの単体試験を通してから新規ディレクトリを有効にする。既存の導入先は上書きしない。

```powershell
py -3.12 scripts/obs-ja/install.py
$env:BCL_EXPECT_OBS_JA = '1'
node scripts/test-obs-captions.mjs
```

学習・測定は `requirements.txt`、PowerShell 7、上記音声と Microsoft Haruka Desktop、Microsoft Ichiro が必要。以下は配信素材を使わずに別候補を作る例。出力先は未使用の場所を指定する。

```powershell
$env:OPENBLAS_NUM_THREADS = '1'
py -3.12 scripts/obs-ja/test_ctc.py
py -3.12 scripts/obs-ja/collect.py .cache/obs-features.npz
py -3.12 scripts/obs-ja/train.py .cache/obs-features.npz .cache/obs-candidate.npz
$dest = Join-Path $env:LOCALAPPDATA 'TanukiBCL/ObsCaptions/ja-candidate'
py -3.12 scripts/obs-ja/install.py --adapter .cache/obs-candidate.npz --dest $dest
py -3.12 scripts/obs-ja/evaluate.py --root $dest --section check
```

既に確認した音声を加える場合は `train.py` に `--clips <JSONファイル>` を渡す。FFmpeg が必要。配列の各要素にローカルファイルの相対パス `file`、開始秒 `start`、終了秒 `end`、正解文 `text` を指定する。1件は8秒以内、VADで1発話、合成音声の学習語彙内に限る。録画や合成音声の特徴キャッシュは配布しない。保存済みの差分での復元に配信素材は不要。

元モデルは FunAudioLLM / Alibaba の [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)、sherpa-onnx の `sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17`。差分にも元モデルの帰属と利用条件を保持する。[第三者の表示](../../native/speech-worker/THIRD-PARTY-NOTICES.md)と共有モデルに付属の `SENSEVOICE-MODEL-LICENSE` を参照。
