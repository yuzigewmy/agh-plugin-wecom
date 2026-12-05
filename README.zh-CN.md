# AGH 企业微信渠道

[English](README.md) | 简体中文

通过企业微信官方 WebSocket 长连接，把智能机器人绑定到 Agnes Harness 专属会话。需要
AGH 渠道桥和 Extension API `^5.26.0`。

## 安装和绑定

```sh
agh plugins add ./agnes-channel-wecom-0.1.0.tgz
```

在 AGH 的**渠道 → 企业微信 → 绑定机器人**中批准操作，用企业微信扫描二维码。扫码账号
需要有创建或授权智能机器人的权限。打开刚授权的机器人私聊，复制并发送 AGH 显示的
完整绑定消息，包括 `绑定` 和 10 位验证码。请勿分享这条消息。扫码服务只返回机器人凭证，
因此需要这一步确认发消息的人能看到已批准的绑定操作。绑定完成后，点击连接卡片的
**进入会话**打开专属会话。

机器人只接收已验证账号的私聊。验证码用于确认身份。完成后可以发送普通消息、
附件和 `/help`、`/status`、`/cancel`、`/preset` 命令。发送 `/new` 时 AGH 保留专属会话绑定。审批在 AGH 会话内处理。
同一机器人和私聊账号续授权后沿用原会话。连接仍在线时直接使用原绑定，断开后再从连接卡片续授权。
企业微信每个机器人只允许一条长连接，其他进程连接同一个机器人时可能替换 AGH 的连接。

## 消息和附件

插件支持发送 Markdown、图片、文件、MP4 视频和 AMR 语音。超过平台图片或视频上限的
媒体可在 20 MiB 内按文件发送，其他音频格式也按文件发送。支持接收私聊文本、语音转写、
文件、图片、视频和图文混排，每条消息最多下载 20 MiB 附件。仅从企业微信媒体域名的公共
HTTPS 地址下载。此插件接入企业微信公有服务，范围为智能机器人私聊。

## 开发验证

使用 Node v24.20.0 安装锁定依赖，准备匹配的 AGH 开发契约，再运行类型检查、测试和打包。

```sh
npm ci --ignore-scripts
AGH_SOURCE=/absolute/path/to/built/agnes-harness npm run prepareSdk
npm run typecheck
npm test
npm run build
npm pack
```

测试使用模拟二维码服务和消息长连接。依赖和原始实现见[来源说明](PROVENANCE.md)。
