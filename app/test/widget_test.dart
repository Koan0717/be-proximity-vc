import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:be_proximity_vc_app/main.dart';
import 'package:be_proximity_vc_app/state/app_controller.dart';

void main() {
  testWidgets('renders all 4 navigation tabs cleanly', (tester) async {
    final controller = AppController();
    await tester.pumpWidget(BeProximityVcApp(controller: controller));

    expect(find.text('be-proximity-vc'), findsOneWidget);
    expect(find.text('ホーム'), findsOneWidget);
    expect(find.text('音声設定'), findsOneWidget);
    expect(find.text('紐付け'), findsOneWidget);
    expect(find.text('Bot設定'), findsOneWidget);

    await tester.tap(find.text('音声設定'));
    await tester.pumpAndSettle();
    expect(find.text('距離減衰・方向感の設定'), findsOneWidget);
    expect(find.text('水中こもり音の設定'), findsOneWidget);

    await tester.tap(find.text('紐付け'));
    await tester.pumpAndSettle();
    expect(find.text('プレイヤー紐付けを追加 / 更新'), findsOneWidget);

    await tester.tap(find.text('Bot設定'));
    await tester.pumpAndSettle();
    expect(find.text('Discord サーバー・振り分け VC 設定'), findsOneWidget);
    await tester.drag(find.byType(ListView), const Offset(0, -500));
    await tester.pumpAndSettle();
    expect(find.text('かんたん Bot 追加ウィザード'), findsOneWidget);

    controller.dispose();
  });
}
