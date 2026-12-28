import assert from "node:assert/strict";
import test from "node:test";
import { PermissionFlagsBits } from "discord.js";
import {
  PANEL_BTN_PROXY_LINK,
  PANEL_BTN_SELF_LINK,
  buildLinkPanelPayload,
  canUseProxyLink,
  extractDiscordUserId,
  sanitizeVoiceChannelName,
} from "../discord/link-panel.js";

test("sanitizeVoiceChannelName cleans control chars and enforces length", () => {
  assert.equal(sanitizeVoiceChannelName("  kakijun071792  "), "kakijun071792");
  assert.equal(sanitizeVoiceChannelName("Steve\n\tAlex"), "Steve Alex");
  assert.equal(sanitizeVoiceChannelName("   ", "fallback"), "fallback");
  assert.equal(sanitizeVoiceChannelName("a".repeat(120)).length, 100);
});

test("extractDiscordUserId accepts raw IDs and mentions", () => {
  assert.equal(extractDiscordUserId("1419282514610094110"), "1419282514610094110");
  assert.equal(extractDiscordUserId("<@1419282514610094110>"), "1419282514610094110");
  assert.equal(extractDiscordUserId("<@!1419282514610094110>"), "1419282514610094110");
  assert.equal(extractDiscordUserId("koan1717"), null);
  assert.equal(extractDiscordUserId("1234"), null);
});

test("canUseProxyLink allows only Administrator or MoveMembers", () => {
  assert.equal(canUseProxyLink(null), false);
  assert.equal(
    canUseProxyLink({ has: (bit) => bit === PermissionFlagsBits.SendMessages }),
    false,
  );
  assert.equal(
    canUseProxyLink({ has: (bit) => bit === PermissionFlagsBits.MoveMembers }),
    true,
  );
  assert.equal(
    canUseProxyLink({ has: (bit) => bit === PermissionFlagsBits.Administrator }),
    true,
  );
});

test("buildLinkPanelPayload renders both self and proxy link buttons", () => {
  const payload = buildLinkPanelPayload({
    mcConnected: false,
    mcWsPort: 19131,
    isPrivateVc: true,
    mcName: null,
  });
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.components.length, 1);
  const buttons = payload.components[0].toJSON().components as Array<{
    custom_id?: string;
    label?: string;
  }>;
  assert.equal(buttons[0].custom_id, PANEL_BTN_SELF_LINK);
  assert.equal(buttons[0].label, "本人紐づけ");
  assert.equal(buttons[1].custom_id, PANEL_BTN_PROXY_LINK);
  assert.equal(buttons[1].label, "代理紐づけ（管理者）");
});
