# be-proximity-vc Behavior Pack（壁遮蔽 JS 判定）

Minecraft 統合版の **Script API (`@minecraft/server`)** を使い、通常のホストワールドでも高速・高精度に壁遮蔽（オクルージョン）を判定する軽量ビヘイビアパックです。

## 特徴
- **透過ブロックを自動除外**：草・花・松明・ランタン・ガラス・板ガラス・水・柵・カーペット・看板・クモの巣・はしご等を遮蔽物として扱いません。
- **扉・トラップドアの状態に対応**：`open_bit` を見て、**開いている時は聞こえ、閉じている時は遮蔽**されます。
- **`@minecraft/server-net` 不要**：通常のホストワールド（Switch/スマホ参加OK）でそのまま動作し、タグ経由で `server-node` の `/wsserver` に結果を渡します。
- **フォールバック対応**：このパックを入れていないワールドでは、`server-node` が自動で従来のコマンド判定（`execute if block ... air`）に切り替わります。

## 導入方法
1. `behavior-pack` フォルダを Minecraft 統合版の `behavior_packs/` にコピーします（Windows なら `%LOCALAPPDATA%\Packages\Microsoft.MinecraftUWP_8wekyb3d8bbwe\LocalState\games\com.mojang\behavior_packs\`）。
2. ワールド設定の「ビヘイビアパック」から **`be-proximity-vc Wall Occlusion`** を有効化します。
3. 通常通りホストから `/wsserver` で `server-node` に接続すると、自動的に Script API モードが検出されます。
