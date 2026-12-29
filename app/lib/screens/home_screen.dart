import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import '../models/bridge_models.dart';
import '../state/app_controller.dart';

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  late final TextEditingController _remoteUrlCtrl;
  late final TextEditingController _remoteTokenCtrl;
  bool _showLogs = true;

  @override
  void initState() {
    super.initState();
    _remoteUrlCtrl =
        TextEditingController(text: widget.controller.settings.remoteBaseUrl);
    _remoteTokenCtrl =
        TextEditingController(text: widget.controller.settings.remoteAuthToken);
  }

  @override
  void dispose() {
    _remoteUrlCtrl.dispose();
    _remoteTokenCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final snap = c.snapshot;
    final scheme = Theme.of(context).colorScheme;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (c.error != null)
          Card(
            color: scheme.errorContainer,
            child: ListTile(
              leading: Icon(Icons.error_outline, color: scheme.onErrorContainer),
              title: Text(
                c.error!,
                style: TextStyle(color: scheme.onErrorContainer),
              ),
              trailing: IconButton(
                icon: const Icon(Icons.close),
                onPressed: c.clearError,
              ),
            ),
          ),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('接続モード', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 12),
                SegmentedButton<AppMode>(
                  segments: [
                    ButtonSegment(
                      value: AppMode.local,
                      enabled: c.isWindows,
                      icon: const Icon(Icons.desktop_windows),
                      label: const Text('ローカル (Windows)'),
                    ),
                    const ButtonSegment(
                      value: AppMode.remote,
                      icon: Icon(Icons.cloud),
                      label: Text('リモート (PC / VPS)'),
                    ),
                  ],
                  selected: {c.settings.mode},
                  onSelectionChanged: (set) => c.updateMode(set.first),
                ),
                if (!c.isWindows) ...[
                  const SizedBox(height: 8),
                  const Text(
                    '※ スマホ版は OS の制限により、PC または VPS で動かしている中継サーバーへ接続して操作します。',
                    style: TextStyle(fontSize: 12, color: Colors.white70),
                  ),
                ],
                const SizedBox(height: 16),
                if (c.settings.mode == AppMode.local) ...[
                  Row(
                    children: [
                      FilledButton.icon(
                        onPressed: c.busy
                            ? null
                            : (c.localRunning || c.connected
                                ? (c.localRunning
                                    ? c.stopLocalServer
                                    : c.disconnect)
                                : c.startLocalServer),
                        icon: Icon(
                          c.localRunning || c.connected
                              ? Icons.stop
                              : Icons.play_arrow,
                        ),
                        label: Text(
                          c.busy
                              ? '処理中...'
                              : (c.localRunning
                                  ? 'サーバーを停止'
                                  : (c.connected ? '接続を解除' : 'サーバー起動 / 接続')),
                        ),
                      ),
                      const SizedBox(width: 12),
                      _StatusChip(
                        label: c.connected ? 'API 接続中' : '未接続',
                        ok: c.connected,
                      ),
                    ],
                  ),
                ] else ...[
                  TextField(
                    controller: _remoteUrlCtrl,
                    decoration: const InputDecoration(
                      labelText: '接続先 URL',
                      hintText: 'https://your-vps.example.com',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: _remoteTokenCtrl,
                    obscureText: true,
                    decoration: const InputDecoration(
                      labelText: '認証キー (API_AUTH_TOKEN)',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      FilledButton.icon(
                        onPressed: c.busy
                            ? null
                            : () {
                                if (c.connected) {
                                  c.disconnect();
                                } else {
                                  c.connectRemote(
                                    baseUrl: _remoteUrlCtrl.text,
                                    authToken: _remoteTokenCtrl.text,
                                  );
                                }
                              },
                        icon: Icon(c.connected ? Icons.link_off : Icons.link),
                        label: Text(c.connected ? '切断' : '接続'),
                      ),
                      const SizedBox(width: 12),
                      _StatusChip(
                        label: c.connected ? '接続中' : '未接続',
                        ok: c.connected,
                      ),
                    ],
                  ),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: ListTile(
            leading: const Icon(Icons.terminal),
            title: const Text('マイクラ側で実行するコマンド'),
            subtitle: const SelectableText('/wsserver localhost:19131'),
            trailing: IconButton(
              tooltip: 'コピー',
              icon: const Icon(Icons.copy),
              onPressed: () {
                Clipboard.setData(
                  const ClipboardData(text: '/wsserver localhost:19131'),
                );
                ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(content: Text('コマンドをコピーしました')),
                );
              },
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      '1 人テスト（防具立てデバッグ）',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const Spacer(),
                    _StatusChip(
                      label: snap?.config.dummySpeakerMode == true
                          ? 'テスト中'
                          : '停止中',
                      ok: snap?.config.dummySpeakerMode == true &&
                          snap?.dummy != null,
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                const Text(
                  '自分の現在地に防具立て (名前: VC_TEST / タグ: be_pvc_dummy) を出して、'
                  '防具立てから自分の声が少し遅れて聞こえるようにします。\n'
                  '離れたり、左右を向いたり、防具立てを水中・洞窟に置くと変化を確認できます。',
                  style: TextStyle(fontSize: 12, color: Colors.white70),
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    FilledButton.icon(
                      onPressed: snap?.mcConnected == true
                          ? () => c.spawnDummy()
                          : null,
                      icon: const Icon(Icons.accessibility_new),
                      label: const Text('防具立てを召喚してテスト開始'),
                    ),
                    OutlinedButton.icon(
                      onPressed: snap?.mcConnected == true
                          ? () => c.clearDummy()
                          : null,
                      icon: const Icon(Icons.delete_outline),
                      label: const Text('防具立てを消す'),
                    ),
                  ],
                ),
                if (snap?.dummy != null) ...[
                  const SizedBox(height: 12),
                  Builder(
                    builder: (_) {
                      final dummy = snap!.dummy!;
                      final listener =
                          snap.players.isNotEmpty ? snap.players.first : null;
                      final distText = listener != null &&
                              listener.dimension == dummy.dimension
                          ? '${listener.position.distanceTo(dummy.position).toStringAsFixed(1)} m'
                          : '別ディメンション';
                      final dirText = listener != null
                          ? dummy.directionFrom(listener)
                          : '-';
                      return Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          Chip(
                            avatar: const Icon(Icons.social_distance, size: 16),
                            label: Text('距離: $distText'),
                          ),
                          Chip(
                            avatar: const Icon(Icons.explore, size: 16),
                            label: Text('方向: $dirText'),
                          ),
                          if (dummy.isUnderwater)
                            const Chip(
                              avatar: Icon(Icons.water, size: 16),
                              label: Text('防具立て: 水中'),
                            ),
                          if (dummy.inCave)
                            const Chip(
                              avatar: Icon(Icons.terrain, size: 16),
                              label: Text('防具立て: 洞窟'),
                            ),
                        ],
                      );
                    },
                  ),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 12),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text('現在の状態', style: Theme.of(context).textTheme.titleMedium),
                    const Spacer(),
                    _StatusChip(
                      label: snap?.mcConnected == true ? 'マイクラ接続中' : 'マイクラ未接続',
                      ok: snap?.mcConnected == true,
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                if (snap == null)
                  const Text('サーバーに接続すると、プレイヤーの座標・水中状態・個別 VC の状況が表示されます。')
                else ...[
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      Chip(label: Text('検出人数: ${snap.players.length}')),
                      Chip(
                        label: Text(
                          'VC 枠: ${snap.slots.where((s) => s.assignedUserId != null).length} / ${snap.slots.length}',
                        ),
                      ),
                      Chip(label: Text('発話中: ${snap.stats.activeSpeakers}')),
                      Chip(
                        label: Text(
                          '距離: ${snap.config.minDistance.toStringAsFixed(0)}〜${snap.config.maxDistance.toStringAsFixed(0)}m',
                        ),
                      ),
                      Chip(
                        label: Text(
                          '水中: ${snap.config.underwaterCutoffHz.toStringAsFixed(0)}Hz',
                        ),
                      ),
                    ],
                  ),
                  const Divider(height: 24),
                  Text('マイクラ内プレイヤー', style: Theme.of(context).textTheme.titleSmall),
                  const SizedBox(height: 8),
                  if (snap.players.isEmpty)
                    const Text('まだプレイヤーが検出されていません。', style: TextStyle(color: Colors.white70))
                  else
                    ...snap.players.map((p) {
                      final discordId = snap.discordIdForMcName(p.name);
                      final mute = discordId != null ? snap.muteStates[discordId] : null;
                      return ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(
                          p.isUnderwater ? Icons.water : Icons.person,
                          color: p.isUnderwater ? Colors.lightBlueAccent : null,
                        ),
                        title: Text(p.name),
                        subtitle: Text(
                          '${p.dimensionLabel} (${p.position.x.toStringAsFixed(1)}, ${p.position.y.toStringAsFixed(1)}, ${p.position.z.toStringAsFixed(1)}) yaw=${p.yRot.toStringAsFixed(0)}°',
                        ),
                        trailing: Wrap(
                          spacing: 4,
                          children: [
                            if (p.isUnderwater)
                              const Chip(
                                label: Text('水中', style: TextStyle(fontSize: 11)),
                                visualDensity: VisualDensity.compact,
                              ),
                            if (p.inCave)
                              const Chip(
                                label: Text('洞窟', style: TextStyle(fontSize: 11)),
                                visualDensity: VisualDensity.compact,
                              ),
                            if (mute?.isMuted == true)
                              const Chip(
                                label: Text('ミュート', style: TextStyle(fontSize: 11)),
                                visualDensity: VisualDensity.compact,
                              ),
                          ],
                        ),
                      );
                    }),
                  const Divider(height: 24),
                  Text('個別 VC プール', style: Theme.of(context).textTheme.titleSmall),
                  const SizedBox(height: 8),
                  if (snap.slots.isEmpty)
                    const Text('利用可能な個別 VC がありません。', style: TextStyle(color: Colors.white70))
                  else
                    ...snap.slots.map((s) => ListTile(
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: Icon(
                            s.connected ? Icons.record_voice_over : Icons.voice_over_off,
                            color: s.connected ? Colors.greenAccent : Colors.grey,
                          ),
                          title: Text(
                            s.channelName.isNotEmpty
                                ? s.channelName
                                : '待機枠 #${s.index + 1}',
                          ),
                          subtitle: Text(
                            s.assignedUserId == null
                                ? (snap.lobbyVcName.isNotEmpty
                                    ? '待機中（振り分け VC「${snap.lobbyVcName}」に入るとマイクラID名で作成）'
                                    : '待機中（振り分け VC に入るとマイクラID名で作成）')
                                : '使用中: user=${s.assignedUserId}',
                          ),
                        )),
                ],
              ],
            ),
          ),
        ),
        if (c.isWindows) ...[
          const SizedBox(height: 12),
          Card(
            child: Column(
              children: [
                ListTile(
                  leading: const Icon(Icons.article_outlined),
                  title: Text('ローカルサーバーログ (${c.logs.length})'),
                  trailing: IconButton(
                    icon: Icon(_showLogs ? Icons.expand_less : Icons.expand_more),
                    onPressed: () => setState(() => _showLogs = !_showLogs),
                  ),
                ),
                if (_showLogs)
                  Container(
                    width: double.infinity,
                    constraints: const BoxConstraints(maxHeight: 220),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: Colors.black54,
                      borderRadius: const BorderRadius.vertical(
                        bottom: Radius.circular(12),
                      ),
                    ),
                    child: SingleChildScrollView(
                      reverse: true,
                      child: SelectableText(
                        c.logs.isEmpty ? 'ログはまだありません。' : c.logs.join('\n'),
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 12,
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip({required this.label, required this.ok});

  final String label;
  final bool ok;

  @override
  Widget build(BuildContext context) {
    return Chip(
      avatar: Icon(
        ok ? Icons.check_circle : Icons.circle_outlined,
        size: 16,
        color: ok ? Colors.greenAccent : Colors.grey,
      ),
      label: Text(label),
      visualDensity: VisualDensity.compact,
    );
  }
}
