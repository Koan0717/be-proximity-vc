import 'package:flutter/material.dart';
import 'screens/audio_screen.dart';
import 'screens/bots_screen.dart';
import 'screens/home_screen.dart';
import 'screens/links_screen.dart';
import 'state/app_controller.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const BeProximityVcApp());
}

class BeProximityVcApp extends StatefulWidget {
  const BeProximityVcApp({super.key, this.controller});

  final AppController? controller;

  @override
  State<BeProximityVcApp> createState() => _BeProximityVcAppState();
}

class _BeProximityVcAppState extends State<BeProximityVcApp> {
  late final AppController _controller;
  late final bool _ownsController;
  int _index = 0;

  @override
  void initState() {
    super.initState();
    _ownsController = widget.controller == null;
    _controller = widget.controller ?? AppController();
    if (_ownsController) {
      _controller.init();
    }
  }

  @override
  void dispose() {
    if (_ownsController) {
      _controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'be-proximity-vc',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF5865F2),
          brightness: Brightness.dark,
        ),
      ),
      home: AnimatedBuilder(
        animation: _controller,
        builder: (context, _) {
          final pages = [
            HomeScreen(controller: _controller),
            AudioScreen(controller: _controller),
            LinksScreen(controller: _controller),
            BotsScreen(controller: _controller),
          ];

          return Scaffold(
            appBar: AppBar(
              title: const Text('be-proximity-vc'),
              actions: [
                Padding(
                  padding: const EdgeInsets.only(right: 16),
                  child: Center(
                    child: Text(
                      _controller.connected ? '● 接続中' : '○ 未接続',
                      style: TextStyle(
                        color: _controller.connected
                            ? Colors.greenAccent
                            : Colors.grey,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ),
              ],
            ),
            body: pages[_index],
            bottomNavigationBar: NavigationBar(
              selectedIndex: _index,
              onDestinationSelected: (i) => setState(() => _index = i),
              destinations: const [
                NavigationDestination(
                  icon: Icon(Icons.home_outlined),
                  selectedIcon: Icon(Icons.home),
                  label: 'ホーム',
                ),
                NavigationDestination(
                  icon: Icon(Icons.graphic_eq_outlined),
                  selectedIcon: Icon(Icons.graphic_eq),
                  label: '音声設定',
                ),
                NavigationDestination(
                  icon: Icon(Icons.link_outlined),
                  selectedIcon: Icon(Icons.link),
                  label: '紐付け',
                ),
                NavigationDestination(
                  icon: Icon(Icons.smart_toy_outlined),
                  selectedIcon: Icon(Icons.smart_toy),
                  label: 'Bot設定',
                ),
              ],
            ),
          );
        },
      ),
    );
  }
}
