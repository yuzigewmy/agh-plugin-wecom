import {
	sessionKeyFor,
	splitChannelText,
	type ChannelAdapter,
	type ChannelEvent,
	type ChannelManifest,
	type ChannelMessage,
	type ChatTarget,
	type ConnectOptions,
	type MessageRef,
} from "@agnes/plugin-runtime/channel-contract";
import { WeComGateway, type Gateway } from "./gateway.js";
import {
	accountIdFor,
	isPairingText,
	scopedCredentials,
	type ScopedCredentials,
} from "./identity.js";
import {
	directEnvelope,
	downloadAttachments,
	messageContent,
	outboundMedia,
	outboundText,
	type DirectMessage,
} from "./messages.js";

type Connection = {
	bot: ScopedCredentials;
	accountId: string;
	signal: AbortSignal;
	abort: AbortController;
	ready: boolean;
	tail: Promise<void>;
	queued: number;
};

export class WeComAdapter implements ChannelAdapter {
	private connection: Connection | undefined;

	constructor(
		readonly manifest: ChannelManifest,
		private readonly gateway: Gateway = new WeComGateway(),
		private readonly download = downloadAttachments,
	) {}

	async connect(options: ConnectOptions): Promise<void> {
		await this.disconnect();
		options.signal.throwIfAborted();
		const bot = scopedCredentials(options.credentials);
		const abort = new AbortController();
		const connection: Connection = {
			bot,
			accountId: accountIdFor(bot.botId, bot.ownerUserId),
			signal: AbortSignal.any([options.signal, abort.signal]),
			abort,
			ready: false,
			tail: Promise.resolve(),
			queued: 0,
		};
		this.connection = connection;
		options.signal.addEventListener(
			"abort",
			() => {
				void this.disconnect();
			},
			{ once: true, signal: abort.signal },
		);
		try {
			await this.gateway.start(
				bot,
				connection.signal,
				(raw) => {
					if (
						this.connection !== connection ||
						!connection.ready ||
						connection.signal.aborted
					)
						return;
					const incoming = directEnvelope(raw, bot.botId);
					if (
						!incoming ||
						incoming.sender !== bot.ownerUserId ||
						isPairingText(incoming.text)
					)
						return;
					if (connection.queued >= 64) {
						options.log.warn("WeCom message queue is full");
						return;
					}
					connection.queued++;
					connection.tail = connection.tail
						.then(() => this.deliver(incoming, options, connection))
						.catch(() => {
							if (!connection.signal.aborted)
								options.log.warn("WeCom message could not be processed");
						})
						.finally(() => {
							connection.queued--;
						});
				},
				(state) => {
					if (this.connection !== connection || connection.signal.aborted)
						return;
					connection.ready = state === "connected";
					options.onStateChange?.({
						status: state,
						...(state === "connected"
							? { accountId: connection.accountId }
							: {}),
						...(state === "auth-expired"
							? { code: "invalid-bot-credentials" }
							: {}),
					});
				},
			);
			connection.signal.throwIfAborted();
		} catch (error) {
			if (this.connection === connection) await this.disconnect();
			throw error;
		}
	}

	async disconnect(): Promise<void> {
		const connection = this.connection;
		if (!connection) return;
		this.connection = undefined;
		connection.abort.abort();
		this.gateway.stop();
		await connection.tail;
	}

	private async deliver(
		incoming: DirectMessage,
		options: ConnectOptions,
		connection: Connection,
	) {
		if (connection.signal.aborted || !connection.ready) return;
		const attachments = await this.download(
			incoming.media,
			connection.signal,
		).catch(() => {
			if (!connection.signal.aborted)
				options.log.warn("WeCom attachment could not be read");
			return [];
		});
		if (
			connection.signal.aborted ||
			!connection.ready ||
			(!incoming.text.trim() && !attachments.length)
		)
			return;
		options.onEvent({
			kind: "message",
			eventId: incoming.id,
			messageId: incoming.id,
			accountId: connection.accountId,
			chat: { id: incoming.sender, type: "dm" },
			sender: { userId: incoming.sender, raw: {} },
			at: new Date().toISOString(),
			text: incoming.text,
			attachments,
			mentions: { bot: false, quoteBot: false, replyToBot: false },
		});
	}

	capabilities() {
		return { ...this.manifest.capabilities, read: { chats: true } };
	}

	async listChats() {
		const connection = this.connection;
		return {
			chats:
				connection?.ready && !connection.signal.aborted
					? [{ id: connection.bot.ownerUserId, chatType: "dm" as const }]
					: [],
		};
	}

	credentialOf(event: ChannelEvent) {
		return {
			kind: "channel" as const,
			channel: this.manifest.id,
			accountId: event.accountId,
			chatId: event.chat.id,
			chatType: event.chat.type,
			userId: event.sender.userId,
			raw: {},
		};
	}

	resolveScope(event: ChannelEvent) {
		return { scope: event.chat.id, isDirectMessage: event.chat.type === "dm" };
	}

	toSession(event: ChannelEvent, context: { tenant: string; agent: string }) {
		const connection = this.connection;
		if (
			event.kind !== "message" ||
			!connection?.ready ||
			connection.signal.aborted ||
			event.accountId !== connection.accountId ||
			event.chat.type !== "dm" ||
			event.chat.id !== connection.bot.ownerUserId ||
			event.sender.userId !== connection.bot.ownerUserId ||
			isPairingText(event.text)
		)
			return null;
		const content = messageContent(event.text, event.attachments);
		if (!content.length) return null;
		const command = event.attachments.length
			? null
			: /^\/(help|status|new|cancel|preset)(?:\s+(.*))?$/.exec(
					event.text.trim(),
				);
		return {
			sessionKey: sessionKeyFor({
				...context,
				channel: this.manifest.id,
				chat: event.chat,
			}),
			credential: this.credentialOf(event),
			eventId: event.eventId,
			messageId: event.messageId,
			content,
			kind: command ? ("command" as const) : ("message" as const),
			...(command?.[1]
				? {
						command: {
							name: command[1],
							args: (command[2] ?? "").split(/\s+/).filter(Boolean),
						},
					}
				: {}),
		};
	}

	render() {
		return null;
	}

	renderApproval(): ChannelMessage {
		return {
			blocks: [{ kind: "text", markdown: "请在 AGH 会话中处理此审批。" }],
		};
	}

	onApprovalAction() {
		return null;
	}

	async update(): Promise<void> {
		throw new Error("WeCom outbound messages cannot be edited by this adapter");
	}

	async send(target: ChatTarget, message: ChannelMessage): Promise<MessageRef> {
		const connection = this.connection;
		if (
			!connection ||
			target.chatId !== connection.bot.ownerUserId ||
			(target.accountId !== undefined &&
				target.accountId !== connection.accountId) ||
			(target.chatType !== undefined && target.chatType !== "dm") ||
			target.threadId !== undefined
		)
			throw new Error("WeCom recipient does not match the verified bot owner");
		const assertReady = () => {
			if (
				this.connection !== connection ||
				connection.signal.aborted ||
				!connection.ready
			)
				throw new Error(
					"WeCom sending stopped because the verified connection is unavailable",
				);
		};
		assertReady();
		const files = outboundMedia(message);
		let receipt: string | undefined;
		try {
			for (const block of message.blocks) {
				assertReady();
				if (block.kind === "file") {
					const file = files.get(block);
					if (!file) continue;
					const media = await this.gateway.upload(
						file.bytes,
						file.name,
						file.type,
					);
					assertReady();
					receipt = await this.gateway.sendMedia(
						target.chatId,
						file.type,
						media,
						file.name,
					);
				} else {
					for (const part of splitChannelText(
						outboundText(block),
						this.manifest.limits.textChars,
					)) {
						assertReady();
						receipt = await this.gateway.sendText(target.chatId, part);
					}
				}
			}
		} catch {
			throw new Error("WeCom delivery could not be confirmed");
		}
		if (!receipt)
			throw new Error("WeCom delivery contained no sendable message");
		return {
			accountId: connection.accountId,
			chatType: "dm",
			chatId: target.chatId,
			messageId: receipt,
		};
	}
}
