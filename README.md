# AGH WeCom channel

English | [简体中文](README.zh-CN.md)

Connect an Enterprise WeChat (WeCom) Smart Bot to a dedicated Agnes Harness
conversation through its official WebSocket long connection. The plugin requires
the AGH channel bridge and Extension API `^5.26.0`.

## Install and bind

Install a built package through the AGH package review:

```sh
agh plugins add ./yuzigewmy-channel-wecom-0.1.2.tgz
```

In AGH, open **Channels → WeCom → Bind bot**, approve the operation, and scan the
QR code in Enterprise WeChat. Your account must be allowed to create or authorize
the Smart Bot. Once the bot connects, use the account that scanned the QR code
to send an ordinary text message in the bot's private chat. AGH binds the
sender of the first valid private text and uses the message as the first input
to a new conversation. Use **Enter conversation** on the connection to open it.

The bot only accepts messages from the bound account. After binding, send
private messages, attachments, or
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
