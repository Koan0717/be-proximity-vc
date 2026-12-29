import 'package:flutter/material.dart';
import '../state/app_controller.dart';

class AudioScreen extends StatefulWidget {
  const AudioScreen({super.key, required this.controller});

  final AppController controller;

  @override
  State<AudioScreen> createState() => _AudioScreenState();
}

class _AudioScreenState extends State<AudioScreen> {
  double? _minDist;
  double? _maxDist;
  double? _panStrength;
  double? _cutoffHz;
  double? _caveWet;
  double? _wallGain;
  double? _wallCutoffHz;
  double? _dummyDelayMs;
  double? _proximityTextDist;

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final snap = c.snapshot;
    final cfg = snap?.config;
    final enabled = c.connected && cfg != null;

    final minD = _minDist ?? cfg?.minDistance ?? 3;
    final maxD = _maxDist ?? cfg?.maxDistance ?? 24;
    final pan = _panStrength ?? cfg?.panStrength ?? 0.85;
    final cutoff = _cutoffHz ?? cfg?.underwaterCutoffHz ?? 500;
    final caveWet = _caveWet ?? cfg?.caveReverbWet ?? 0.4;
    final wallGain = _wallGain ?? cfg?.wallOcclusionGain ?? 0;
    final wallCutoff = _wallCutoffHz ?? cfg?.wallMuffleCutoffHz ?? 600;
    final dummyDelay = _dummyDelayMs ?? cfg?.dummyEchoDelayMs ?? 500;
    final ptxDist = _proximityTextDist ?? cfg?.proximityTextMaxDistance ?? 24;

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (!enabled)
          const Card(
            child: ListTile(
              leading: Icon(Icons.info_outline),
              title: Text('先に「ホーム」タブでサーバーへ接続してください。'),
            ),
          ),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('距離減衰・方向感の設定', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 12),
                Text('そのままの音量で聞こえる距離: ${minD.toStringAsFixed(0)} m'),
                Slider(
                  value: minD.clamp(0, 15),
                  min: 0,
                  max: 15,
                  divisions: 15,
                  label: '${minD.toStringAsFixed(0)}m',
                  onChanged: enabled
                      ? (v) => setState(() => _minDist = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          final safeMax = maxD <= v ? v + 2 : maxD;
                          setState(() {
                            _minDist = null;
                            _maxDist = null;
                          });
                          await c.updateMixerConfig({
                            'minDistance': v,
                            'maxDistance': safeMax,
                          });
                        }
                      : null,
                ),
                const SizedBox(height: 8),
                Text('完全に聞こえなくなる距離: ${maxD.toStringAsFixed(0)} m'),
                Slider(
                  value: maxD.clamp(5, 60),
                  min: 5,
                  max: 60,
                  divisions: 55,
                  label: '${maxD.toStringAsFixed(0)}m',
                  onChanged: enabled
                      ? (v) => setState(() => _maxDist = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          final safeMin = minD >= v ? (v - 1).clamp(0, 15) : minD;
                          setState(() {
                            _minDist = null;
                            _maxDist = null;
                          });
                          await c.updateMixerConfig({
                            'minDistance': safeMin,
                            'maxDistance': v,
                          });
                        }
                      : null,
                ),
                const SizedBox(height: 8),
                Text('左右の方向感（立体パン）: ${(pan * 100).round()}%'),
                Slider(
                  value: pan.clamp(0, 1),
                  min: 0,
                  max: 1,
                  divisions: 20,
                  label: '${(pan * 100).round()}%',
                  onChanged: enabled
                      ? (v) => setState(() => _panStrength = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _panStrength = null);
                          await c.updateMixerConfig({'panStrength': v});
                        }
                      : null,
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
                Text('水中こもり音の設定', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                Text('カットオフ周波数: ${cutoff.toStringAsFixed(0)} Hz（低いほど強くこもります）'),
                Slider(
                  value: cutoff.clamp(250, 1500),
                  min: 250,
                  max: 1500,
                  divisions: 25,
                  label: '${cutoff.toStringAsFixed(0)}Hz',
                  onChanged: enabled
                      ? (v) => setState(() => _cutoffHz = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _cutoffHz = null);
                          await c.updateMixerConfig({'underwaterCutoffHz': v});
                        }
                      : null,
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  children: [
                    ActionChip(
                      label: const Text('強め (350Hz)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'underwaterCutoffHz': 350})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('標準 (500Hz)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'underwaterCutoffHz': 500})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('弱め (800Hz)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'underwaterCutoffHz': 800})
                          : null,
                    ),
                  ],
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
                Text('洞窟エコー（リバーブ）の設定', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                Text('反響の強さ: ${(caveWet * 100).round()}%'),
                Slider(
                  value: caveWet.clamp(0, 0.8),
                  min: 0,
                  max: 0.8,
                  divisions: 16,
                  label: '${(caveWet * 100).round()}%',
                  onChanged: enabled
                      ? (v) => setState(() => _caveWet = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _caveWet = null);
                          await c.updateMixerConfig({'caveReverbWet': v});
                        }
                      : null,
                ),
                Wrap(
                  spacing: 8,
                  children: [
                    ActionChip(
                      label: const Text('弱め (20%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'caveReverbWet': 0.2})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('標準 (40%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'caveReverbWet': 0.4})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('強め (65%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'caveReverbWet': 0.65})
                          : null,
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('洞窟エコーを強制 ON（テスト用）'),
                  subtitle: const Text('地上にいても洞窟の響き方をすぐに試せます'),
                  value: cfg?.forceCaveReverb ?? false,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'forceCaveReverb': v})
                      : null,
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
                Text('壁遮蔽（オクルージョン）の設定', style: Theme.of(context).textTheme.titleMedium),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('壁遮蔽を有効にする'),
                  subtitle: const Text('壁や閉じた扉などを挟むと声を遮断・減衰します'),
                  value: cfg?.wallOcclusionEnabled ?? true,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'wallOcclusionEnabled': v})
                      : null,
                ),
                Text('壁越しの音量: ${(wallGain * 100).round()}%（0%で完全無音）'),
                Slider(
                  value: wallGain.clamp(0, 1),
                  min: 0,
                  max: 1,
                  divisions: 20,
                  label: '${(wallGain * 100).round()}%',
                  onChanged: enabled
                      ? (v) => setState(() => _wallGain = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _wallGain = null);
                          await c.updateMixerConfig({'wallOcclusionGain': v});
                        }
                      : null,
                ),
                Wrap(
                  spacing: 8,
                  children: [
                    ActionChip(
                      label: const Text('無音 (0%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'wallOcclusionGain': 0})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('小 (20%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'wallOcclusionGain': 0.2})
                          : null,
                    ),
                    ActionChip(
                      label: const Text('中 (40%)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig({'wallOcclusionGain': 0.4})
                          : null,
                    ),
                  ],
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('壁越しにこもった音にする（ローパス）'),
                  subtitle: const Text('壁越しの音量を 20% などにすると効果的です'),
                  value: cfg?.wallMuffleEnabled ?? false,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'wallMuffleEnabled': v})
                      : null,
                ),
                Text('壁越しカットオフ周波数: ${wallCutoff.toStringAsFixed(0)} Hz（低いほどこもります）'),
                Slider(
                  value: wallCutoff.clamp(250, 1500),
                  min: 250,
                  max: 1500,
                  divisions: 25,
                  label: '${wallCutoff.toStringAsFixed(0)}Hz',
                  onChanged: enabled
                      ? (v) => setState(() => _wallCutoffHz = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _wallCutoffHz = null);
                          await c.updateMixerConfig({'wallMuffleCutoffHz': v});
                        }
                      : null,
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
                Text('1 人デバッグ設定', style: Theme.of(context).textTheme.titleMedium),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('防具立てスピーカーモード'),
                  subtitle: const Text('VC_TEST の防具立てから自分の声を遅延再生します'),
                  value: cfg?.dummySpeakerMode ?? false,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'dummySpeakerMode': v})
                      : null,
                ),
                Text('防具立てデバッグ遅延: ${dummyDelay.toStringAsFixed(0)} ms'),
                Slider(
                  value: dummyDelay.clamp(100, 800),
                  min: 100,
                  max: 800,
                  divisions: 14,
                  label: '${dummyDelay.toStringAsFixed(0)}ms',
                  onChanged: enabled
                      ? (v) => setState(() => _dummyDelayMs = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _dummyDelayMs = null);
                          await c.updateMixerConfig({'dummyEchoDelayMs': v});
                        }
                      : null,
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('単純エコー（防具立てを使わず自分の声をそのまま返す）'),
                  subtitle: const Text('防具立てなしですぐに水中・洞窟だけ試したい時に使います'),
                  value: cfg?.selfEchoDebug ?? false,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'selfEchoDebug': v})
                      : null,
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
                  '近接テキスト設定（ミュート参加者向け）',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('近接テキストを有効にする'),
                  subtitle: const Text('マイクラ内の /t や VC 設定画面から近くの人だけに送信できます'),
                  value: cfg?.proximityTextEnabled ?? true,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'proximityTextEnabled': v})
                      : null,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('ミュート中のみ送信を許可する'),
                  subtitle: const Text('Discord またはマイクラ内でミュート中の人だけ送信可能にします'),
                  value: cfg?.proximityTextMuteOnly ?? true,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig({'proximityTextMuteOnly': v})
                      : null,
                ),
                const SizedBox(height: 4),
                Text('届く距離: ${ptxDist.toStringAsFixed(0)} m'),
                Slider(
                  value: ptxDist.clamp(3, 60),
                  min: 3,
                  max: 60,
                  divisions: 57,
                  label: '${ptxDist.toStringAsFixed(0)}m',
                  onChanged: enabled
                      ? (v) => setState(() => _proximityTextDist = v)
                      : null,
                  onChangeEnd: enabled
                      ? (v) async {
                          setState(() => _proximityTextDist = null);
                          await c.updateMixerConfig({
                            'proximityTextMaxDistance': v,
                          });
                        }
                      : null,
                ),
                Wrap(
                  spacing: 8,
                  children: [
                    ActionChip(
                      label: const Text('近め (12m)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig(
                                {'proximityTextMaxDistance': 12},
                              )
                          : null,
                    ),
                    ActionChip(
                      label: const Text('標準 (24m)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig(
                                {'proximityTextMaxDistance': 24},
                              )
                          : null,
                    ),
                    ActionChip(
                      label: const Text('広め (40m)'),
                      onPressed: enabled
                          ? () => c.updateMixerConfig(
                                {'proximityTextMaxDistance': 40},
                              )
                          : null,
                    ),
                  ],
                ),
                const Divider(),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('壁越しを遮断する'),
                  subtitle: const Text('壁で完全に遮られた相手には届かないようにします'),
                  value: cfg?.proximityTextWallOcclusion ?? true,
                  onChanged: enabled
                      ? (v) =>
                          c.updateMixerConfig({'proximityTextWallOcclusion': v})
                      : null,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('メッセージに距離 (m) を表示する'),
                  value: cfg?.proximityTextShowDistance ?? true,
                  onChanged: enabled
                      ? (v) =>
                          c.updateMixerConfig({'proximityTextShowDistance': v})
                      : null,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('画面下（アクションバー）にも表示する'),
                  subtitle: const Text('チャット欄に加えて画面下にも通知を出します'),
                  value: cfg?.proximityTextShowActionbar ?? false,
                  onChanged: enabled
                      ? (v) =>
                          c.updateMixerConfig({'proximityTextShowActionbar': v})
                      : null,
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: const Text('近くの相手の Discord 個別 VC にも転送する'),
                  subtitle: const Text('届いた相手の個別 VC テキストチャットにも表示します'),
                  value: cfg?.proximityTextForwardDiscord ?? false,
                  onChanged: enabled
                      ? (v) => c.updateMixerConfig(
                            {'proximityTextForwardDiscord': v},
                          )
                      : null,
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
