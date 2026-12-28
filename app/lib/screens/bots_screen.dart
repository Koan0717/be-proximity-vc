import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:url_launcher/url_launcher.dart';
import '../models/bridge_models.dart';
import '../services/api_client.dart';
import '../state/app_controller.dart';

class BotsScreen extends StatefulWidget {
  const BotsScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<BotsScreen> createState() => _BotsScreenState();
}

class _BotsScreenState extends State<BotsScreen> {
  late final TextEditingController _guildCtrl;
  late final TextEditingController _lobbyCtrl;
  late final TextEditingController _categoryCtrl;
  late final TextEditingController _serverPathCtrl;
  final _newTokenCtrl = TextEditingController();
  bool _verifying = false;

  @override
  void initState() {
    super.initState();
    final s = widget.controller.settings;
    _guildCtrl = TextEditingController(text: s.guildId);
    _lobbyCtrl = TextEditingController(text: s.lobbyVcId);
    _categoryCtrl = TextEditingController(text: s.privateCategoryId);
    _serverPathCtrl = TextEditingController(text: s.serverNodePath);
  }

  @override
  void dispose() {
    _guildCtrl.dispose();
    _lobbyCtrl.dispose();
    _categoryCtrl.dispose();
    _serverPathCtrl.dispose();
    _newTokenCtrl.dispose();
    super.dispose();
  }

  Future<void> _openPortalAndCopyName() async {
    final nextNum = widget.controller.settings.bots.length + 1;
    final suggestedName = 'be-vc-relay-$nextNum';
    await Clipboard.setData(ClipboardData(text: suggestedName));
    final uri = Uri.parse(DiscordBotHelper.developerPortalUrl);
    await launchUrl(uri, mode: LaunchMode.externalApplication);
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text('おすすめ名「$suggestedName」をコピーして作成画面を開きました')),
    );
  }

  Future<void> _verifyAndAddToken() async {
    var token = _newTokenCtrl.text.trim();
    if (token.isEmpty) {
      final clip = await Clipboard.getData(Clipboard.kTextPlain);
      token = clip?.text?.trim() ?? '';
    }
    if (token.isEmpty) {
      _showMsg('Bot トークンを貼り付けてください。');
      return;
    }

    setState(() => _verifying = true);
    try {
      final info = await DiscordBotHelper.verifyBotToken(token);
      await widget.controller.addOrUpdateBot(
        BotEntry(
          token: token,
          clientId: info.id,
          username: info.displayName,
        ),
      );
      _newTokenCtrl.clear();
      _showMsg('Bot を登録しました: ${info.displayName}');
    } catch (e) {
      _showMsg(e.toString().replaceFirst('Exception: ', ''));
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  Future<void> _inviteBot(BotEntry bot) async {
    var clientId = bot.clientId;
    if (clientId.isEmpty) {
      try {
        final info = await DiscordBotHelper.verifyBotToken(bot.token);
        clientId = info.id;
        await widget.controller.addOrUpdateBot(
          bot.copyWith(clientId: info.id, username: info.displayName),
        );
      } catch (e) {
        _showMsg(e.toString().replaceFirst('Exception: ', ''));
        return;
      }
    }
    final uri = Uri.parse(DiscordBotHelper.buildInviteUrl(clientId));
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  }

  void _showMsg(String msg) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final bots = c.settings.bots;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Text(
                      'Discord サーバー基本設定',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const Spacer(),
                    if (c.isWindows)
                      OutlinedButton.icon(
                        onPressed: () async {
                          try {
                            final msg = await c.importFromDotEnv();
                            _guildCtrl.text = c.settings.guildId;
                            _lobbyCtrl.text = c.settings.lobbyVcId;
                            _categoryCtrl.text = c.settings.privateCategoryId;
                            _serverPathCtrl.text = c.settings.serverNodePath;
                            _showMsg(msg);
                          } catch (e) {
                            _showMsg(
                              e.toString().replaceFirst('Exception: ', ''),
                            );
                          }
                        },
                        icon: const Icon(Icons.file_download),
                        label: const Text('既存の .env から取り込む'),
                      ),
                  ],
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _guildCtrl,
                  decoration: const InputDecoration(
                    labelText: 'サーバー ID (DISCORD_GUILD_ID)',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _lobbyCtrl,
                  decoration: const InputDecoration(
                    labelText: 'ロビー VC のチャンネル ID',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _categoryCtrl,
                  decoration: const InputDecoration(
                    labelText: '個別 VC を作るカテゴリ ID（任意）',
                    border: OutlineInputBorder(),
                  ),
                ),
                if (c.isWindows) ...[
                  const SizedBox(height: 12),
                  TextField(
                    controller: _serverPathCtrl,
                    decoration: const InputDecoration(
                      labelText: 'server-node フォルダのパス（ローカル起動用）',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 4),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: const Text('アプリ起動時に自動でサーバーを起動する（Windows）'),
                    subtitle: const Text('開くだけでそのまま使えるようにします'),
                    value: c.settings.autoStartLocal,
                    onChanged: (v) async {
                      await c.saveSettings(
                        c.settings.copyWith(autoStartLocal: v),
                      );
                    },
                  ),
                ],
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: () async {
                    await c.saveSettings(
                      c.settings.copyWith(
                        guildId: _guildCtrl.text.trim(),
                        lobbyVcId: _lobbyCtrl.text.trim(),
                        privateCategoryId: _categoryCtrl.text.trim(),
                        serverNodePath: _serverPathCtrl.text.trim(),
                      ),
                    );
                    _showMsg('設定を保存しました');
                  },
                  icon: const Icon(Icons.save),
                  label: const Text('基本設定を保存'),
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
                  'かんたん Bot 追加ウィザード',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                const Text(
                  '同時接続できる最大人数 = 登録した Bot の数です。\n'
                  '① 下のボタンで作成ページを開く（おすすめ名も自動コピー）\n'
                  '② New Application → Bot → Reset Token でコピー\n'
                  '③ トークンを検証して追加 → 「サーバーに招待」を押すだけ！',
                  style: TextStyle(fontSize: 13, color: Colors.white70),
                ),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  onPressed: _openPortalAndCopyName,
                  icon: const Icon(Icons.open_in_new),
                  label: const Text('Discord Developer Portal を開く'),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _newTokenCtrl,
                  obscureText: true,
                  decoration: const InputDecoration(
                    labelText: 'Bot トークン（空のまま押すとクリップボードから自動貼付）',
                    border: OutlineInputBorder(),
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: _verifying ? null : _verifyAndAddToken,
                  icon: const Icon(Icons.verified_user),
                  label: Text(_verifying ? '確認中...' : 'トークンを検証して追加'),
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
                  '登録済みの Bot (${bots.length}体 / 最大 ${bots.length}人同時通話)',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                const SizedBox(height: 8),
                if (bots.isEmpty)
                  const Text(
                    'まだ Bot が登録されていません。',
                    style: TextStyle(color: Colors.white70),
                  )
                else
                  ...List.generate(bots.length, (i) {
                    final b = bots[i];
                    return ListTile(
                      contentPadding: EdgeInsets.zero,
                      leading: CircleAvatar(child: Text('${i + 1}')),
                      title: Text(
                        b.username.isNotEmpty
                            ? b.username
                            : 'Bot #${i + 1}（未検証）',
                      ),
                      subtitle: Text(
                        '${b.isCoordinator ? "司令兼中継" : "中継専用"} / ${b.maskedToken}',
                      ),
                      trailing: Wrap(
                        spacing: 4,
                        children: [
                          TextButton.icon(
                            onPressed: () => _inviteBot(b),
                            icon: const Icon(Icons.group_add, size: 18),
                            label: const Text('招待'),
                          ),
                          IconButton(
                            tooltip: '削除',
                            icon: const Icon(Icons.delete_outline),
                            onPressed: () => c.removeBotAt(i),
                          ),
                        ],
                      ),
                    );
                  }),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
