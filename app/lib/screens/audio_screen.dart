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
  double? _cutoffHz;

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final snap = c.snapshot;
    final cfg = snap?.config;
    final enabled = c.connected && cfg != null;

    final minD = _minDist ?? cfg?.minDistance ?? 3;
    final maxD = _maxDist ?? cfg?.maxDistance ?? 24;
    final cutoff = _cutoffHz ?? cfg?.underwaterCutoffHz ?? 500;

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
                Text('距離減衰の設定', style: Theme.of(context).textTheme.titleMedium),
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
          child: SwitchListTile(
            title: const Text('1 人テスト用エコー（自分の声を自分にも返す）'),
            subtitle: const Text('1 人で水中こもり音を確認するときだけ ON にします'),
            value: cfg?.selfEchoDebug ?? false,
            onChanged: enabled
                ? (v) => c.updateMixerConfig({'selfEchoDebug': v})
                : null,
          ),
        ),
      ],
    );
  }
}
