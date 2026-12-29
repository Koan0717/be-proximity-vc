# be-proximity-vc リソースパック

マイクラ内で使用する以下のカスタムアイテムの見た目（16x16 ドット絵）と日本語/英語表示名を提供します。

- `pvc:settings` — **VC設定**（歯車 ⚙️ アイコン）
- `pvc:mic_mute` — **マイクミュート**（緑マイク：使用するとミュートになり、解除アイテムに切り替わります）
- `pvc:mic_unmute` — **マイクミュート解除**（赤斜線マイク：使用するとミュート解除され、ミュートアイテムに切り替わります）

## テクスチャ PNG の生成手順

初回のみ、リポジトリルートで以下を実行して PNG テクスチャを生成してください（外部パッケージ不要）。

```bash
node resource-pack/generate_textures.mjs
```

実行すると以下が生成されます。
- `resource-pack/textures/items/pvc_settings_gear.png`
- `resource-pack/textures/items/pvc_mic_mute.png`
- `resource-pack/textures/items/pvc_mic_unmute.png`
- `resource-pack/pack_icon.png`

生成後、`behavior-pack/` と `resource-pack/` の両方をマイクラのワールドへ導入して有効化してください。
