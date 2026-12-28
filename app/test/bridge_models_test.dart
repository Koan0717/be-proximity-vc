import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:be_proximity_vc_app/models/bridge_models.dart';
import 'package:be_proximity_vc_app/services/api_client.dart';
import 'package:be_proximity_vc_app/services/local_server_runner.dart';
import 'package:be_proximity_vc_app/services/secret_store.dart';

void main() {
  test('BridgeSnapshot parses server-node payload accurately', () {
    final json = <String, dynamic>{
      'engine': 'node',
      'mcConnected': true,
      'players': [
        {
          'uniqueId': 'abc-123',
          'name': 'Steve',
          'position': {'x': 10.5, 'y': 64.0, 'z': -2.0},
          'yRot': 90,
          'dimension': 0,
          'isUnderwater': true,
          'updatedAt': 1000,
        },
      ],
      'slots': [
        {
          'index': 0,
          'botId': 'bot-1',
          'channelId': 'vc-1',
          'channelName': 'be-vc-1',
          'assignedUserId': 'u-1',
          'connected': true,
        },
      ],
      'links': {'u-1': 'Steve'},
      'muteStates': {
        'u-1': {
          'selfMute': true,
          'selfDeaf': false,
          'serverMute': false,
          'serverDeaf': false,
        },
      },
      'config': {
        'minDistance': 3,
        'maxDistance': 24,
        'underwaterCutoffHz': 500,
        'underwaterQ': 0.707,
        'underwaterGainDb': 0,
        'underwaterHysteresisMs': 150,
        'gainSmoothMs': 50,
        'filterSmoothMs': 80,
        'selfEchoDebug': true,
      },
      'stats': {
        'tickCount': 123,
        'activeSpeakers': 1,
        'activeListeners': 1,
        'encodeErrors': 0,
      },
      'updatedAt': 2000,
    };

    final snap = BridgeSnapshot.fromJson(json);
    expect(snap.mcConnected, isTrue);
    expect(snap.players.single.name, 'Steve');
    expect(snap.players.single.isUnderwater, isTrue);
    expect(snap.players.single.dimensionLabel, '現世');
    expect(snap.discordIdForMcName('steve'), 'u-1');
    expect(snap.muteStates['u-1']?.isMuted, isTrue);
    expect(snap.config.underwaterCutoffHz, 500);
    expect(snap.config.selfEchoDebug, isTrue);
  });

  test('DummySpeakerState computes relative direction from listener yaw', () {
    const listener = PlayerState(
      uniqueId: 'p1',
      name: 'Alice',
      position: Vec3(x: 0, y: 64, z: 0),
      yRot: 0, // +Z 向き
      dimension: 0,
      isUnderwater: false,
      inCave: false,
      updatedAt: 0,
    );
    const dummyRight = DummySpeakerState(
      uniqueId: 'd1',
      name: 'VC_TEST',
      position: Vec3(x: -5, y: 64, z: 0),
      dimension: 0,
      isUnderwater: false,
      inCave: true,
      updatedAt: 0,
    );
    const dummyFront = DummySpeakerState(
      uniqueId: 'd2',
      name: 'VC_TEST',
      position: Vec3(x: 0, y: 64, z: 8),
      dimension: 0,
      isUnderwater: false,
      inCave: false,
      updatedAt: 0,
    );
    expect(dummyRight.directionFrom(listener), contains('右'));
    expect(dummyFront.directionFrom(listener), '正面');
  });

  test('DiscordBotHelper computes exact permission bits and invite URL', () {
    expect(DiscordBotHelper.requiredPermissions, 20007952);
    final url = DiscordBotHelper.buildInviteUrl('123456789');
    expect(url, contains('client_id=123456789'));
    expect(url, contains('permissions=20007952'));
    expect(url, contains('scope=bot%20applications.commands'));
  });

  test('Discord guild and channel options parse API JSON cleanly', () {
    final g = DiscordGuildOption.fromJson({'id': '999', 'name': 'Test Server'});
    expect(g.id, '999');
    expect(g.name, 'Test Server');

    final vc = DiscordChannelOption.fromJson({
      'id': '111',
      'name': '振り分けVC',
      'type': 2,
      'parent_id': '222',
      'position': 3,
    });
    expect(vc.isVoice, isTrue);
    expect(vc.isCategory, isFalse);

    final cat = DiscordChannelOption.fromJson({
      'id': '222',
      'name': '通話カテゴリ',
      'type': 4,
      'position': 0,
    });
    expect(cat.isCategory, isTrue);
  });

  test('redactSecrets masks configured tokens cleanly', () {
    final masked = redactSecrets(
      'error with super_secret_token_12345 in line',
      ['super_secret_token_12345'],
    );
    expect(masked, 'error with ***REDACTED*** in line');
    expect(masked, isNot(contains('super_secret_token_12345')));
  });

  test('WindowsDpapiSecretBackend encrypts and roundtrips secrets', () async {
    if (!Platform.isWindows) return;
    final tempDir = await Directory.systemTemp.createTemp('be_pvc_dpapi_');
    try {
      final file = File('${tempDir.path}\\secrets.dpapi');
      final backend = WindowsDpapiSecretBackend(targetFile: file);
      const plain = '{"remoteAuthToken":"tok_secret_987654","bots":[]}';

      await backend.writeSecretsJson(plain);
      expect(file.existsSync(), isTrue);
      final cipherOnDisk = await file.readAsString();
      expect(cipherOnDisk, isNot(contains('tok_secret_987654')));

      final restored = await backend.readSecretsJson();
      expect(restored, plain);
    } finally {
      await tempDir.delete(recursive: true);
    }
  });
}
