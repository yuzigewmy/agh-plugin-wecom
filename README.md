# AGH WeCom channel

English | [简体中文](README.zh-CN.md)

Connect an Enterprise WeChat (WeCom) Smart Bot to a dedicated Agnes Harness
conversation through its official WebSocket long connection. The plugin requires
the AGH channel bridge and Extension API `^5.26.0`.

## Install and bind

Install a built package through the AGH package review:

```sh
agh plugins add ./agnes-channel-wecom-0.1.0.tgz
```

In AGH, open **Channels → WeCom → Bind bot**, approve the operation, and scan the
QR code in Enterprise WeChat. Your account must be allowed to create or authorize
the Smart Bot. Open the authorized bot's private chat and copy the complete
binding message from AGH, including `绑定` and the 10-character code. Keep this
message private. The QR result
authorizes the bot but does not identify the scanner's chat account, so this step
proves which DM belongs to the person who can see the approved attempt. AGH sets
up the dedicated conversation. Use **Enter conversation** on the connection to
open it.

The bot only accepts messages from that verified account. The marked one-time message is
consumed by setup. After binding, send normal private messages, attachments, or
`/help`, `/status`, `/cancel` and `/preset`. AGH keeps the binding on its
dedicated conversation when you send `/new`. AGH handles approvals in
the conversation. Reauthorization requires the same bot and private chat owner
to retain that conversation. Reuse an existing live connection. If it has
disconnected, reauthorize from its connection card. WeCom allows one long
connection per bot, so a connection opened by another process can replace the
one AGH is using.

## Messages and media

The adapter sends Markdown and native images, documents, MP4 video, and AMR voice
when accepted by WeCom. It sends larger images or videos up to 20 MiB and other
audio formats as files. It accepts private text, voice transcription, files,
images, video, and mixed text/image messages. Each inbound message can contain up
to 20 MiB of downloaded attachments. Downloads use verified public HTTPS
destinations on WeCom media domains. The plugin connects to the public WeCom
Smart Bot service. Group chats, self-hosted WeCom servers, webhooks, history and
enterprise business APIs are outside this plugin's scope.

## Development

```sh
npm ci --ignore-scripts
AGH_SOURCE=/absolute/path/to/built/agnes-harness npm run prepareSdk
npm run typecheck
npm test
npm run build
npm pack
```

Build with Node v24.20.0. The bundle includes the pinned official WeCom SDK and
uses the AGH host for sessions, secrets, and channel lifecycle. Tests simulate the
QR service and transport. See [provenance](PROVENANCE.md).
