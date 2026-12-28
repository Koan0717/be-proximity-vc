import 'package:flutter/material.dart';
import '../state/app_controller.dart';

class LinksScreen extends StatefulWidget {
  const LinksScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<LinksScreen> createState() => _LinksScreenState();
}

class _LinksScreenState extends State<LinksScreen> {
  final _discordIdCtrl = TextEditingController();
  final _mcNameCtrl = TextEditingController();

  @override
  void dispose() {
    _discordIdCtrl.dispose();
    _mcNameCtrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final snap = c.snapshot;
    final links = snap?.links ?? const <String, String>{};
    final players = snap?.players ?? const [];

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'プレイヤー紐付けを追加 / 更新',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 4),
                const Text(
                  'Discord 側で「/link <マイクラ名>」を打ってもらっても自動で反映されます。',
                  style: TextStyle(fontSize: 12, color: Colors.white70),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _discordIdCtrl,
                  decoration: const InputDecoration(
                    labelText: 'Discord ユーザー ID（数字）',
                    hintText: '例: 1419282514610094110',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _mcNameCtrl,
                  decoration: const InputDecoration(
                    labelText: 'マイクラ統合版のプレイヤー名',
                    hintText: '例: Steve',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (players.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: players
                        .map(
                          (p) => ActionChip(
                            label: Text(p.name),
                            onPressed: () =>
                                setState(() => _mcNameCtrl.text = p.name),
                          ),
                        )
                        .toList(),
                  ),
                ],
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: c.connected
                      ? () async {
                          final id = _discordIdCtrl.text.trim();
                          final mc = _mcNameCtrl.text.trim();
                          if (id.isEmpty || mc.isEmpty) return;
                          await c.setPlayerLink(id, mc);
                          _discordIdCtrl.clear();
                          _mcNameCtrl.clear();
                        }
                      : null,
                  icon: const Icon(Icons.save),
                  label: const Text('紐付けを保存'),
                ),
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
                Text(
                  '登録済みの紐付け (${links.length})',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                if (links.isEmpty)
                  const Text(
                    'まだ登録がありません。',
                    style: TextStyle(color: Colors.white70),
                  )
                else
                  ...links.entries.map(
                    (entry) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.link),
                      title: Text(entry.value),
                      subtitle: Text('Discord ID: ${entry.key}'),
                      trailing: IconButton(
                        tooltip: '削除',
                        icon: const Icon(Icons.delete_outline),
                        onPressed: c.connected
                            ? () => c.removePlayerLink(entry.key)
                            : null,
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
