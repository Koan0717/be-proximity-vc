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

## 対応バージョン

- Minecraft 統合版（Bedrock Edition）**`1.21.100` 以降**（`@minecraft/server` `2.1.0` / `@minecraft/server-ui` `2.0.0`）

## 使い方

1. 先に `node resource-pack/generate_textures.mjs` を実行してテクスチャ PNG を生成する
2. ワールドに `behavior-pack/` と `resource-pack/` の両方を適用し、有効化する
3. ゲーム内で以下のコマンドが使えます（カスタムコマンドは管理者 / OP のみ実行可能）：
   - `/vc item`（または `/pvc:vc item`）— 全プレイヤーに **VC設定・ミュートアイテム** を配布し、自動復旧を有効にする（すでに持っている人には重複配布しません）
   - `/vc item off`（または `/vc item_off`）— 自動復旧を停止する
   - `/vc settings` — VC設定画面を直接開く
   - `/vc mute` / `/vc unmute` — マイクミュートを切り替え

   互換用の `/scriptevent` コマンドも利用できます：
   - `/scriptevent pvc:item` — 全員へ配布＆自動復旧 ON
   - `/scriptevent pvc:item_off` — 自動復旧 OFF
   - `/scriptevent pvc:give` — 実行者本人に不足分のロック付きアイテムを付与
   - `/scriptevent pvc:settings` / `/scriptevent pvc:mute` / `/scriptevent pvc:unmute`

## 配布アイテムの仕様

- インベントリ内で**自由に移動可能**ですが、**落とせない・チェストに入れられない**（`ItemLockMode.inventory`）かつ**死亡時も消えない**（`keepOnDeath = true`）設定で配布されます。
- ミュート ↔ ミュート解除でアイテムが切り替わる際もロック・死亡時保持設定を引き継ぎます。
- `/vc item` で自動復旧を ON にしている間は、ワールド再起動後も維持され、途中参加・リスポーン時やバグ等でアイテムが消えた場合（約3秒連続欠損を確認後）に自動で再配布されます。
- ドラッグ移動中やオフハンド保持中は所持中とみなすため、重複増殖しません。

## server-node との同期方法

`/wsserver` 経由で以下を自動読み取りして音声ミックスに反映します。
- タグ `pvc_muted`（マイクラ内ミュート状態）
- スコアボード `pvc_mic`（各プレイヤーのマイク音量 %）
- スコアボード `pvc_v_<slot>`（各聞き手から見たスロット相手プレイヤーの音量 %）
- タグ `pvc_bp_active` / `pvc_slot_<n>` / `pvc_blk_<n>` / `pvc_soft_<n>`（3段階壁遮蔽）
