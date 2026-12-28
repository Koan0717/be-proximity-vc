import 'dart:async';
import 'dart:convert';
import 'dart:io';

/// 秘密情報をログに出さないためのマスク処理
String redactSecrets(String line, Iterable<String> secrets) {
  var result = line;
  for (final secret in secrets) {
    final s = secret.trim();
    if (s.length >= 8 && result.contains(s)) {
      result = result.replaceAll(s, '***REDACTED***');
    }
  }
  return result;
}

class LocalServerRunner {
  LocalServerRunner({required this.onLog, required this.onExit});

  final void Function(String line) onLog;
  final void Function(int exitCode) onExit;

  Process? _process;
  StreamSubscription<String>? _stdoutSub;
  StreamSubscription<String>? _stderrSub;
  List<String> _activeSecrets = const [];

  bool get isRunning => _process != null;

  Future<void> start({
    required String serverNodeDir,
    required Map<String, String> envOverrides,
    required List<String> secretsToRedact,
  }) async {
    if (!Platform.isWindows) {
      throw Exception('ローカル起動は Windows 版でのみ利用できます。');
    }
    if (_process != null) return;

    _activeSecrets = secretsToRedact;
    final distEntry = File('$serverNodeDir\\dist\\index.js');
    final executable = distEntry.existsSync() ? 'node' : 'npm.cmd';
    final args = distEntry.existsSync() ? ['dist/index.js'] : ['run', 'start'];
    onLog('[App] 実行: $executable ${args.join(' ')}');

    final proc = await Process.start(
      executable,
      args,
      workingDirectory: serverNodeDir,
      environment: envOverrides,
      runInShell: false,
    );
    _process = proc;

    _stdoutSub = proc.stdout
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .listen((line) => onLog(redactSecrets(line, _activeSecrets)));
    _stderrSub = proc.stderr
        .transform(utf8.decoder)
        .transform(const LineSplitter())
        .listen((line) => onLog('[ERR] ${redactSecrets(line, _activeSecrets)}'));

    proc.exitCode.then((code) {
      _cleanupSubscriptions();
      _process = null;
      onExit(code);
    });
  }

  Future<void> stop() async {
    final proc = _process;
    if (proc == null) return;
    try {
      proc.stdin.writeln('quit');
      await proc.stdin.flush();
    } catch (_) {
      // ignore
    }
    final exited = await proc.exitCode.timeout(
      const Duration(seconds: 4),
      onTimeout: () {
        proc.kill();
        return -1;
      },
    );
    _cleanupSubscriptions();
    _process = null;
    if (exited == -1) {
      onLog('[App] プロセスを強制終了しました');
    }
  }

  void _cleanupSubscriptions() {
    _stdoutSub?.cancel();
    _stdoutSub = null;
    _stderrSub?.cancel();
    _stderrSub = null;
  }
}
