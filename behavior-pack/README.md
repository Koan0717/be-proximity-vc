# be-proximity-vc Behavior Pack

Script API (JavaScript) を使って以下を提供するビヘイビアパックです。

1. **高精度な 3 段階の壁遮蔽（オクルージョン）判定**（草・花・松明・ガラス・水・開いた扉などを透過し、回り込み `soft` / 完全遮蔽 `hard` を判定）
2. **ゲーム内 VC 設定 UI**（`@minecraft/server-ui`）
   - 自分のマイク音量（0%〜200%、10%刻み）
   - ワールド内にいる他プレイヤーごとの聞こえる音量（0%〜200%、10%刻み）
   - マイクミュート / 解除切り替え、音量リセット
3. **カスタムアイテム**（見た目は `resource-pack/` で提供）
   - `pvc:settings`（歯車 ⚙️ の **VC設定** アイテム）：使用すると設定画面が開く
   - `pvc:mic_mute`（**マイクミュート** アイテム）：使用するとミュートになり、手持ちが `pvc:mic_unmute` に切り替わる
   - `pvc:mic_unmute`（**マイクミュート解除** アイテム）：使用するとミュート解除され、手持ちが `pvc:mic_mute` に切り替わる

## 使い方

1. 先に `node resource-pack/generate_textures.mjs` を実行してテクスチャ PNG を生成する
2. ワールドに `behavior-pack/` と `resource-pack/` の両方を適用し、有効化する
3. ゲーム内で以下のコマンドが使えます：
   - `/scriptevent pvc:give` — 歯車設定アイテムとマイクミュートアイテムを取得
   - `/scriptevent pvc:settings` — VC設定画面を直接開く
   - `/scriptevent pvc:mute` / `/scriptevent pvc:unmute` — マイクミュートを切り替え

## server-node との同期方法

`/wsserver` 経由で以下を自動読み取りして音声ミックスに反映します。
- タグ `pvc_muted`（マイクラ内ミュート状態）
- スコアボード `pvc_mic`（各プレイヤーのマイク音量 %）
- スコアボード `pvc_v_<slot>`（各聞き手から見たスロット相手プレイヤーの音量 %）
- タグ `pvc_bp_active` / `pvc_slot_<n>` / `pvc_blk_<n>` / `pvc_soft_<n>`（3段階壁遮蔽）
