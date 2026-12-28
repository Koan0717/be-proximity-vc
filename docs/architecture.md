# アーキテクチャ設計メモ（be-proximity-vc）

## 1. 全体方針（Flutter 2 モード ＋ 共通エンジン API）

操作画面（`app/`）と中継エンジン（`server-node/` / 将来の `core-rust/`）を分離し、同じ管理 API（HTTP + WebSocket）で繋ぎます。

- **ローカルモード（Windows のみ・VPS 不要）**: Flutter アプリに中継エンジンを同梱して `localhost` で接続。
- **リモートモード（Windows / iOS / Android）**: 自宅 PC や VPS に置いた常駐エンジンへ **HTTPS / WSS + 認証キー** で接続。
  - iOS は OS の制限でバックグラウンドサーバー維持ができないためリモートモード専用。
  - 秘密情報（Bot トークン・認証キー）は `flutter_secure_storage` に保存し、ログや Git には含めない。

### 共通管理 API（予定）

| 種別 | パス | 用途 |
| :--- | :--- | :--- |
| REST | `GET /api/health` | 生存確認・エンジン種別（`node` / `rust`） |
| REST | `GET /api/status` | 接続中のプレイヤー一覧、個別 VC プール使用状況、マイクラ接続状態 |
| REST | `POST /api/control/start` / `stop` | 中継サービスの開始・停止 |
| REST | `PATCH /api/config` | 距離減衰（`minDistance` / `maxDistance`）や水中フィルタ設定の更新 |
| WS | `GET /api/events` | 座標・水中状態・ミュート状態・ログのリアルタイム配信 |

## 2. Discord 側（1 人 1 VC ＋ 複数 Bot プール）

Discord の同じ VC 内では「聞く人ごとに違う音量・声質」を出せず、Bot 1 体は 1 サーバーで VC 1 つまでしか入れません。そのため以下の方式を採用します。

- **ロビー VC → 個別 VC 自動移動**: プレイヤーが入口 VC に入ると、**司令 Bot（1 体）** が事前作成済みの空き個別 VC と専用中継 Bot を割り当てて移動します。
- **規約・レート制限対策**: 複数 Bot による REST レート制限回避は禁止。VC 移動・権限編集などの REST 処理は司令 Bot 1 体の FIFO キューに集約し、個別 Bot は音声送受信のみに限定します。
- **DAVE E2EE（2026 年必須化）**:
  - 1 人 1 VC は初期接続後にメンバーの入退室（MLS エポック遷移）が起きないため、多人数 VC より復号失敗（`#11419` 等）を踏みづらい構造です。
  - Node.js では `@discordjs/voice@^0.19.2`（`0.20.0` の `AudioPacket` 変更にも対応）、`@snazzah/davey@^0.2`、`sodium-native`、ネイティブ版 `@discordjs/opus` を使用します。
  - `joinVoiceChannel` では `selfDeaf: false`、`group: botId`、`daveEncryption: true` が必須です。
  - `playOpusPacket` を直接呼ぶ場合は、発話開始時に `setSpeaking(true)`、無音移行時に Opus 無音フレーム（`0xF8 0xFF 0xFE`）× 5 ＋ `setSpeaking(false)` を送ります。
- **ミュート検知**:
  - 無音化自体は Discord 側で音声パケットが止まるため自動完結。
  - ゲーム内表示には司令 Bot が `VOICE_STATE_UPDATE`（`selfMute` / `selfDeaf` / `serverMute` / `serverDeaf`）を拾ってマイクラ側へ送ります。

## 3. Minecraft 統合版側（通常ホストワールド `/wsserver`）

- **双方向 WebSocket**: ホスト端末から `/wsserver <url>` で接続（PC/スマホなら `ws://localhost:19131`、Switch は LAN IP または TLS 付き `wss://` を実機テスト）。
- **座標・向き・次元（5〜8 Hz）**: `/querytarget @a` をポーリング。`/list` の順序は信用せず、未知の `uniqueId` 出現時に **1 回だけ `/querytarget "<名前>"`** を叩いて `Map<uniqueId, name>` をキャッシュします。
- **頭の水没判定（3〜4 Hz）**:
  1. `tag @a remove uw`（**必ず毎回解除する**）
  2. `execute as @a at @s anchored eyes if block ^ ^ ^ water run tag @s add uw`
  3. `execute as @a at @s anchored eyes if block ^ ^ ^ flowing_water run tag @s add uw`
  4. `testfor @a[tag=uw]`
  - ※ `~ ~1.62 ~` は泳ぎ・スニーク時に頭の位置とズレるため使用しない。
- **ミュート表示**: `/title "<名前>" actionbar` を使用。actionbar は約 3 秒で消えるため、ミュート中は約 1.5 秒ごとに再送する（リソースパック併用時は `font/glyph_E0.png` や JSON UI で赤ミュートマイク表示）。
- **BDS を使う場合の補足**: Dedicated Server（`@minecraft/server-net` 利用可）であれば `/wsserver` の手動接続やコマンドポーリングが不要になり、Behavior Pack から直接 20 Hz で座標・`getHeadLocation()`・水没状態を双方向通信できます（ただしコンソールからのワンクリック参加は制限されます）。

## 4. リアルタイム音声処理（DSP）

- **フォーマット**: 48 kHz / 20 ms / 960 サンプル。Opus デコード → モノラル `Float32Array` → 距離減衰・水中フィルタ・左右パン → ステレオ加算（自分の声は除外）→ リミッター＆ソフトクリップ → Opus エンコード。
- **距離減衰**: `d <= 3m` で `1.0`、`d >= 24m` で `0.0`、中間は `(3/d) * cos^2(t * π/2)`（`0.6 * dMax` から滑らかに 0 へ）。別ディメンションはスキップ。音量は時定数約 50 ms で直線補間してジッパー音を防ぐ。
- **左右定位（パン）**: Bedrock yaw `ψ` から前方 `f=(-sin ψ, cos ψ)`・右 `r=(-cos ψ, -sin ψ)` を求め、`pan = clamp(((v·r)/h) * min(1, h) * 0.7, -0.7, 0.7)`（`h < 1e-6` はガード）。等パワーパンを `√2` で正規化し正面で音量 1 を維持。
- **水中こもり音**: 2 次 RBJ Biquad ローパスフィルタ（カットオフ `900 Hz`、`Q = 0.707`、`+2 dB` ゲイン補正）。話し手側と聞き手側に 1 つずつ配置し、両方水中なら自然に 4 次で強くこもる。150 ms のヒステリシスと 32 サンプル単位の `log(fc)` + 補正ゲインのランプ（時定数約 80 ms）でクリック音を防ぐ。
- **音割れ防止**: ピークリミッター（`-2.5 dBFS`、アタック `1 ms`、リリース `100 ms`）→ ソフトクリップ（`0.85` 超過分を `tanh` で丸める）。
- **周期スケジューラ**: Windows の `setInterval(20)` は精度が粗いため `process.hrtime.bigint()` 基準でドリフト補正する。
- **遅延目安**: 全体で約 150〜300 ms（通常の Discord 通話より +70〜150 ms 程度）。

## 5. 段階的ロードマップ

1. **Step 0（現在）**: `server-node` で Discord DAVE 音声エコーテストとマイクラ `/wsserver` 疎通テスト。
2. **Step 1**: 2 人・2 Bot・ダミー座標で距離減衰ミキサー。
3. **Step 2**: `/wsserver` 実座標・`anchored eyes` 水中判定を統合。
4. **Step 3**: 司令 Bot によるロビー VC 自動振り分け・事前作成 VC プール・ゲーム内ミュート表示。
5. **Step 4**: 共通管理 API を実装し、`app/`（Flutter）を接続（ローカル／リモート 2 モード）。
6. **Step 5**: Android 内蔵・多人数安定化が必要になったら `core-rust/`（`djs_voice` + `davey` + `flutter_rust_bridge`）を実装。
