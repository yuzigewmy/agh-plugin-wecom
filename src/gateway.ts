import { WSClient } from "@wecom/aibot-node-sdk";
import type { BotCredentials } from "./identity.js";

export type MediaKind = "image" | "voice" | "video" | "file";
export type ConnectionState =
	| "connected"
	| "reconnecting"
	| "auth-expired"
	| "disconnected";

export interface Gateway {
	start(
		bot: BotCredentials,
		signal: AbortSignal,
		onMessage: (body: unknown) => void,
		onState: (state: ConnectionState) => void,
	): Promise<void>;
	stop(): void;
	sendText(recipient: string, text: string): Promise<string>;
	upload(bytes: Buffer, name: string, type: MediaKind): Promise<string>;
	sendMedia(
		recipient: string,
		type: MediaKind,
		mediaId: string,
		title?: string,
	): Promise<string>;
}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const activeBots = new Set<string>();
type SocketLease = {
	botId: string;
	socket: WSClient;
	retired: AbortController;
};

export class WeComBotActiveError extends Error {
	constructor() {
		super("The WeCom bot connection is already active");
	}
}

export class WeComGateway implements Gateway {
	private lease: SocketLease | undefined;

	async start(
		bot: BotCredentials,
		signal: AbortSignal,
		onMessage: (body: unknown) => void,
		onState: (state: ConnectionState) => void,
	): Promise<void> {
		signal.throwIfAborted();
		if (this.lease || activeBots.has(bot.botId))
			throw new WeComBotActiveError();
		const socket = new WSClient({
			botId: bot.botId,
			secret: bot.secret,
			logger: quiet,
			maxReconnectAttempts: -1,
		});
		const lease = { botId: bot.botId, socket, retired: new AbortController() };
		this.lease = lease;
		activeBots.add(bot.botId);
		signal.addEventListener("abort", () => this.stop(), {
			once: true,
			signal: lease.retired.signal,
		});
		let authenticated = false;
		const current = () =>
			this.lease === lease && !lease.retired.signal.aborted && !signal.aborted;
		const retire = (state: "disconnected" | "auth-expired") => {
			if (!current()) return;
			this.stop();
			onState(state);
		};
		socket.on("message", ({ body }) => {
			if (current() && authenticated) onMessage(body);
		});
		socket.on("authenticated", () => {
			if (current()) {
				authenticated = true;
				onState("connected");
			}
		});
		socket.on("disconnected", () => {
			if (current()) {
				authenticated = false;
				onState("reconnecting");
			}
		});
		socket.on("event.disconnected_event", () => retire("disconnected"));
		socket.on("error", (error) => {
			if (
				error.message.startsWith("Authentication failed: ") ||
				("code" in error && error.code === "WS_AUTH_FAILURE_EXHAUSTED")
			)
				retire("auth-expired");
		});

		const timeout = AbortSignal.any([
			signal,
			lease.retired.signal,
			AbortSignal.timeout(20_000),
		]);
		try {
			await new Promise<void>((resolve, reject) => {
				const cleanup = () => {
					timeout.removeEventListener("abort", cancel);
					socket.off("authenticated", ready);
					socket.off("error", failed);
				};
				const ready = () => {
					cleanup();
					resolve();
				};
				const failed = () => {
					cleanup();
					reject(new Error("WeCom bot authentication failed"));
				};
				const cancel = () => {
					cleanup();
					reject(new Error("WeCom connection did not authenticate"));
				};
				timeout.addEventListener("abort", cancel, { once: true });
				socket.once("authenticated", ready);
				socket.once("error", failed);
				try {
					socket.connect();
				} catch {
					failed();
				}
			});
			signal.throwIfAborted();
		} catch (error) {
			if (this.lease === lease) this.stop();
			throw error;
		}
	}

	stop(): void {
		const lease = this.lease;
		if (!lease) return;
		lease.retired.abort();
		lease.socket.disconnect();
		this.lease = undefined;
		activeBots.delete(lease.botId);
	}

	async sendText(recipient: string, text: string): Promise<string> {
		const receipt = await this.client().sendMessage(recipient, {
			msgtype: "markdown",
			markdown: { content: text },
		});
		return receipt.headers.req_id;
	}

	async upload(bytes: Buffer, name: string, type: MediaKind): Promise<string> {
		const result = await this.client().uploadMedia(bytes, {
			type,
			filename: name,
		});
		if (!result.media_id)
			throw new Error("WeCom did not return an uploaded media identifier");
		return result.media_id;
	}

	async sendMedia(
		recipient: string,
		type: MediaKind,
		mediaId: string,
		title?: string,
	): Promise<string> {
		const receipt = await this.client().sendMediaMessage(
			recipient,
			type,
			mediaId,
			type === "video" && title ? { title } : undefined,
		);
		return receipt.headers.req_id;
	}

	private client(): WSClient {
		const socket = this.lease?.socket;
		if (!socket?.isConnected) throw new Error("The WeCom bot is disconnected");
		return socket;
	}
}
