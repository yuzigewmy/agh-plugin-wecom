# Provenance

This plugin is licensed under Apache-2.0. Its integration design references the
Agnes Code WeCom assistant adapter and QR orchestration at revision `1357a95`,
including `packages/channels/src/adapters/assistant-sockets.ts`,
`packages/channels/src/adapters/assistant-wecom-media.ts`, and
`packages/channels/src/assistant-pairing.ts`. Agnes Code copyright remains with
the Agnes contributors. Neither the shared runner nor the desktop application
is bundled.

- [WeCom Smart Bot SDK](https://github.com/WecomTeam/aibot-node-sdk), pinned to
  `@wecom/aibot-node-sdk@1.0.7`, supplies the official socket and media protocol
  implementation. Its MIT license and bundled dependency notices are recorded
  in `NOTICE`.
- [Official WeCom OpenClaw CLI](https://www.npmjs.com/package/@wecom/wecom-openclaw-cli/v/1.1.1)
  supplies the QR protocol reference through its published QR client. The plugin
  implements the two QR requests directly and does not bundle the CLI.
- The package manifest follows the public Agnes Harness Extension API channel
  contract. AGH resolves secrets and owns conversation and adapter lifecycle.

The WeCom brand PNG is carried over from Agnes Code at revision `1357a95`,
`packages/package-manager/bundled-plugins/assistant/src/assets/channels/WeComBrand.png`.
The mark identifies the messaging provider. Brand rights remain with their owner.
