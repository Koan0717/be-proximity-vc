# be-proximity-vc

Minecraft 統合版（通常ホストワールド）と **Discord だけ** で完結する、距離減衰・立体音響・水中こもり音・洞窟リバーブ・壁遮蔽・ミュート同期対応の近接ボイスチャットです。

## 主な機能

- **通常ホストワールド対応**：外部 WebSocket サーバーへ `/wsserver` で接続（アドオンなしでも基本動作可能）
- **Discord 完結**：参加者は「振り分け VC」に入るだけでマイクラ ID 名の個別 VC が自動作成・移動され、Discord のミュートがそのまま連動（起動前から VC に入っている人も自動で取り込み、VC・マイクラ両方から 10 秒以上離れると個別 VC を自動削除）
- **リアルな音声加工**：距離減衰・左右の立体感（パン）と後方頭影・水中こもり音（ローパスフィルタ）・洞窟エコー（リバーブ）・3 段階の壁遮蔽／回り込み判定
- **ゲーム内 VC 設定 UI ＆アイテム（アドオン導入時）**：歯車の設定アイテム・マイクミュート/解除アイテム・`/vc item` によるロック付き全員配布＆欠損時の自動復旧
- **1 人テスト（防具立てデバッグ）**：`VC_TEST` 防具立てを召喚し、距離・方向・水中・洞窟の変化を 1 人で体験可能
- **クロスプラットフォームアプリ（Flutter）**：
  - Windows 版：ローカルモード（VPS なし・内蔵エンジン起動）／リモートモード
  - Android 版：リモートモード（PC / VPS の管理 API へ接続して操作）
  - iOS 版：リモートモード（現在はソースからのビルドが必要）

詳しい設計は [docs/architecture.md](docs/architecture.md) を参照してください。

---

## ダウンロード（GitHub Releases）

最新のアプリと Minecraft 統合版パックは、以下の **Releases ページ** からダウンロードできます。

👉 **[最新リリースを開く（GitHub Releases）](https://github.com/Koan0717/be-proximity-vc/releases/latest)**

| ファイル名 | 対象 | 内容 |
| :--- | :--- | :--- |
| **`be-proximity-vc-windows-x64.zip`** | Windows（64bit） | 管理アプリ本体＋ビルド済み `server-node/` 同梱 |
| **`be-proximity-vc-android.apk`** | Android | リモート操作用アプリ（APK・デバッグ署名） |
| **`be-proximity-vc.mcaddon`** | Minecraft 統合版（おすすめ） | BP / RP まとめ版（開くだけで両方インポート・`1.21.100` 以降対応） |
| `be-proximity-vc-bp.mcpack` | Minecraft 統合版 | ビヘイビアパック単体（壁遮蔽判定・設定 UI・`/vc item`） |
| `be-proximity-vc-rp.mcpack` | Minecraft 統合版 | リソースパック単体（カスタムアイテム見た目・表示名） |

> ※ iOS 版の配布ファイル（IPA）は現時点で用意していないため、利用する場合はソースからビルドしてください。

---

## インストール方法

### 1. Windows 版アプリ（おすすめ・PC 1 台で完結）

#### ローカルモード（VPS なし・この PC で Bot と音声中継を動かす場合）
1. **[Node.js 22 以降](https://nodejs.org/)** をインストールします。
2. [Releases ページ](https://github.com/Koan0717/be-proximity-vc/releases/latest) から `be-proximity-vc-windows-x64.zip` をダウンロードして、分かりやすい場所（例：`C:\be-proximity-vc`）にすべて展開します。
3. **初回のみ**、展開したフォルダ内の **`setup-local-server.bat`** をダブルクリックして依存パッケージを入れます。
4. **`be_proximity_vc_app.exe`** を起動します。
5. アプリ内の **「Bot 設定」** タブで、以下を設定します（設定は自動で安全に保存されます）：
   - Discord Bot のトークンを追加（2 人で遊ぶ場合は司令 Bot ＋ 追加 Bot の合計 2 体）
   - 各 Bot の **「招待」** ボタンから対象の Discord サーバーへ参加させる（必要な権限は自動付与されます）
   - **「サーバーを選択」** → **「振り分け VC」** を選ぶと自動で全 Bot に反映されます

> ※ リモートモード（別 PC / VPS のサーバーへ接続して操作するだけ）なら Node.js と `setup-local-server.bat` は不要です。`be_proximity_vc_app.exe` をそのまま起動し、接続先 URL と認証キー（`API_AUTH_TOKEN`）を入力してください。

### 2. Android 版アプリ（リモート操作）

1. [Releases ページ](https://github.com/Koan0717/be-proximity-vc/releases/latest) から `be-proximity-vc-android.apk` をスマホにダウンロードします。
2. APK を開き、端末の **「提供元不明のアプリのインストール」** を許可してインストールします。
3. PC や VPS で動かしている中継サーバーの **URL** と **認証キー（`API_AUTH_TOKEN`）** を入力して接続します（同一 LAN の `http://` 接続にも対応）。

### 3. Minecraft 統合版アドオン（任意・おすすめ）

アドオンを入れなくても基本の距離減衰・水中こもり・洞窟エコー・ミュート連携は動きますが、入れると **高精度な 3 段階壁遮蔽** と **ゲーム内 VC 設定 UI／ミュートアイテム** が使えるようになります。

1. [Releases ページ](https://github.com/Koan0717/be-proximity-vc/releases/latest) から **`be-proximity-vc.mcaddon`** をダウンロードして開くと、ビヘイビアパック（BP）とリソースパック（RP）の両方が自動インポートされます。
   - うまくいかない場合は `be-proximity-vc-bp.mcpack` と `be-proximity-vc-rp.mcpack` をそれぞれ開いてください。
2. ワールド設定で BP・RP の **両方を有効化** します。
3. ワールド設定で **チートを ON** にし、マイクラのゲーム設定で **「暗号化された WebSocket を要求する」を OFF** にします（ローカル `ws://` 接続用）。

> ※ 統合版 **`1.21.100` 以降** が必要です。

---

## 基本的な使い方

1. **Windows アプリを起動** すると、登録済みの全 Bot が自動で起動します。
2. マイクラのワールドに入り、チャット欄で次を実行します（アプリ画面にコピー用コマンドが表示されます）：
   ```text
   /wsserver localhost:19131
   ```
3. 参加者が Discord の **「振り分け VC」** に入ると、**マイクラ ID 名の個別 VC** が自動作成されて移動します。
   - Bot 起動前から振り分け VC に入っていた場合も、起動後に自動で個別 VC へ移動します。
   - まだマイクラ ID と紐づけられていない場合は、個別 VC のテキストチャットに **「本人紐づけ」** / **「代理紐づけ（管理者）」** ボタン付きの案内パネルが表示されます（Discord の `/link` や `/vc-panel` でも操作可能）。
   - 個別 VC とマイクラの両方から **10 秒以上** いなくなると、個別 VC は自動で削除されます。

### ゲーム内コマンド（アドオン導入時・管理者 / OP のみ）

| コマンド | 内容 |
| :--- | :--- |
| `/vc item` | 全プレイヤーに **VC設定・ミュートアイテム** を配布し、自動復旧を ON にします |
| `/vc item off` | 自動復旧を OFF にします |
| `/vc settings` | VC 設定画面（マイク音量・プレイヤー別音量・ミュート・リセット）を直接開きます |
| `/vc mute` / `/vc unmute` | マイクミュートを切り替えます |

- 配布されたアイテムはインベントリ内で **自由に移動できますが、落とせない・チェストに入れられない・死亡時も消えない** 設定になっています。
- すでに持っている人には重複配布されません。自動復旧が ON の間はワールド再起動後も維持され、途中参加やバグ消滅時に自動で再配布されます。
- 互換用の `/scriptevent pvc:item`・`pvc:item_off`・`pvc:give`・`pvc:settings`・`pvc:mute`・`pvc:unmute` も利用できます。

### 1 人テスト（防具立てデバッグ）

ホーム画面の **「防具立てを召喚してテスト開始」** を押すと、現在地に防具立て（名前：`VC_TEST` / タグ：`be_pvc_dummy`）が出現し、自分の声が少し遅れて防具立ての位置から再生されます。離れたり向きを変えたり、水中・洞窟に置いて音の変化を確認できます。

### Bot に必要な Discord 権限

アプリの **「招待」** ボタンから追加すると、必要な権限が自動で付与されます。

`チャンネルの管理` / `チャンネルを見る` / `メッセージを送信` / `埋め込みリンク` / `メッセージ履歴を読む` / `接続` / `発言` / `メンバーを移動`

---

## フォルダ構成

| フォルダ | 中身 |
| :--- | :--- |
| `app/` | Flutter 製管理アプリ（Windows / Android / iOS） |
| `server-node/` | Node.js + TypeScript の中継サーバー・管理 API・Step 0 検証ツール |
| `behavior-pack/` | Minecraft 統合版ビヘイビアパック（3 段階壁遮蔽・設定 UI・`/vc item`） |
| `resource-pack/` | Minecraft 統合版リソースパック（カスタムアイテムの見た目・表示名） |
| `core-rust/` | 将来の Rust 製音声/中継コア（プレースホルダ） |
| `docs/` | 全体設計・プロトコル・音声処理の仕様メモ |

---

## 開発者向け（ソースからの起動・テスト）

### Windows アプリをソースから起動

- **1 クリック起動**：ルートフォルダの `Start-Windows-App.bat` をダブルクリックすると Release 版アプリが起動し、初回は既存の `server-node/.env` を自動取り込み → 裏でサーバーまで自動起動します。
- **開発モード起動**：
  ```powershell
  cd app
  flutter pub get
  flutter run -d windows
  ```

### 中継サーバー（`server-node`）単体起動・Step 0 検証

```powershell
cd server-node
npm install
Copy-Item .env.example .env
```

- **本体サーバー起動**：`npm start`（管理 API：`http://127.0.0.1:8787/api/health`、`API_HOST` をローカル以外に変更する場合は `API_AUTH_TOKEN` 必須）
- **`/wsserver` 疎通テスト**：`npm run verify:bedrock`（マイクラから `/wsserver localhost:19131`）
- **Discord 音声エコー＆水中こもり音テスト**：`npm run verify:echo`（`.env` に `DISCORD_TOKEN`・`DISCORD_GUILD_ID`・`DISCORD_VOICE_CHANNEL_ID` を記入）

> **Switch ホストを使う場合**：Switch 単体では `localhost` が使えないため、PC / VPS の IP（または TLS 付き `wss://`）で疎通できるか実機で確認してください。

### テスト

```powershell
# 中継サーバー
cd server-node
npm run typecheck
npm run build
npm test

# Flutter アプリ
cd ..\app
flutter test
```
