import type {
	ChannelAuthFlow,
	ChannelAuthStartInput,
	ChannelAuthStep,
} from "@agnes/plugin-runtime/channel-contract";
import {
	accountIdFor,
	botCredentials,
	makePairingText,
	type BotCredentials,
} from "./identity.js";
import { WeComBotActiveError, WeComGateway, type Gateway } from "./gateway.js";
import { directEnvelope } from "./messages.js";

const QR_ORIGIN = "https://work.weixin.qq.com";
const QR_TTL_MS = 300_000;
const QR_POLL_MS = 3_000;
const RESPONSE_BYTES = 65_536;
const EXPIRED = {
	state: "expired",
	message: "企业微信绑定已过期，请重新扫码。",
} as const;

type QrResponse = {
	data?: {
		scode?: unknown;
		auth_url?: unknown;
		status?: unknown;
		bot_info?: { botid?: unknown; secret?: unknown };
	};
};

function qrLink(value: unknown): string {
	if (typeof value !== "string" || value.length > 2048)
		throw new Error("Invalid WeCom QR link");
	const url = new URL(value);
	if (url.origin !== QR_ORIGIN || url.username || url.password || url.hash)
		throw new Error("Invalid WeCom QR origin");
	return url.href;
}

function platformCode(): number {
	return (
		({ darwin: 1, win32: 2, linux: 3 } as Record<string, number>)[
			process.platform
		] ?? 0
	);
}

async function requestQr(
	url: URL,
	signal: AbortSignal,
	request: typeof fetch,
): Promise<QrResponse> {
	const response = await request(url, {
		redirect: "error",
		signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
	});
	if (!response.ok || !response.body)
		throw new Error("WeCom QR service unavailable");
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		for (;;) {
			const next = await reader.read();
			if (next.done) break;
			length += next.value.length;
			if (length > RESPONSE_BYTES) throw new Error("Invalid WeCom QR response");
			chunks.push(next.value);
		}
		signal.throwIfAborted();
		return JSON.parse(Buffer.concat(chunks).toString("utf8")) as QrResponse;
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

function failed(code: string, message: string): ChannelAuthStep {
	return { state: "failed", code, message };
}

export async function startWeComAuth(
	input: ChannelAuthStartInput,
	{
		request = fetch,
		createGateway = () => new WeComGateway(),
		now = Date.now,
	}: {
		request?: typeof fetch;
		createGateway?: () => Gateway;
		now?: () => number;
	} = {},
): Promise<ChannelAuthFlow> {
	if (input.mode !== "qr") throw new Error("WeCom onboarding requires QR");
	const abort = new AbortController();
	const signal = AbortSignal.any([input.signal, abort.signal]);
	const generate = new URL("/ai/qc/generate", QR_ORIGIN);
	generate.searchParams.set("source", "wecom-cli");
	generate.searchParams.set("plat", String(platformCode()));
	let code: string;
	let current: ChannelAuthStep;
	const expiresAt = now() + QR_TTL_MS;
	try {
		const qr = (await requestQr(generate, signal, request)).data;
		if (typeof qr?.scode !== "string" || !qr.scode || qr.scode.length > 2048)
			throw new Error("WeCom did not return a QR state");
		code = qr.scode;
		current = {
			state: "qr",
			qrPayload: qrLink(qr.auth_url),
			expiresAt: new Date(expiresAt).toISOString(),
		};
	} catch {
		signal.throwIfAborted();
		return {
			next: async () =>
				failed("wecom-qr", "暂时无法获取企业微信二维码，请检查网络后重试。"),
		};
	}

	let displayed = false;
	let nextPoll = now();
	let errors = 0;
	let gateway: Gateway | undefined;
	let socketWork: Promise<void> | undefined;
	let ownerChallenge: string | undefined;
	const stopSocket = () => {
		gateway?.stop();
		gateway = undefined;
	};
	signal.addEventListener("abort", stopSocket, { once: true });

	function awaitOwner(bot: BotCredentials) {
		current = { state: "scanned", hint: "扫码成功，正在连接企业微信机器人…" };
		const socket = createGateway();
		gateway = socket;
		const resume = () => {
			ownerChallenge ??= makePairingText();
			current = {
				state: "scanned",
				hint: `打开刚授权的企业微信机器人私聊，发送完整的绑定消息：${ownerChallenge}`,
			};
		};
		socketWork = socket
			.start(
				bot,
				signal,
				(body) => {
					if (
						signal.aborted ||
						gateway !== socket ||
						current.state !== "scanned" ||
						now() >= expiresAt
					)
						return;
					const incoming = directEnvelope(body, bot.botId);
					if (
						!incoming ||
						incoming.type !== "text" ||
						incoming.text.trim().toUpperCase() !== ownerChallenge
					)
						return;
					current = {
						state: "completed",
						credentials: { ...bot, ownerUserId: incoming.sender },
						accountMeta: {
							accountId: accountIdFor(bot.botId, incoming.sender),
						},
					};
					ownerChallenge = undefined;
					stopSocket();
				},
				(state) => {
					if (
						signal.aborted ||
						gateway !== socket ||
						current.state !== "scanned"
					)
						return;
					if (state === "connected") resume();
					if (state === "auth-expired" || state === "disconnected") {
						current = failed(
							"wecom-socket",
							"企业微信机器人连接已失效，请确认长连接权限并重新扫码。",
						);
						stopSocket();
					}
				},
			)
			.catch((error: unknown) => {
				if (signal.aborted || gateway !== socket) return;
				if (error instanceof WeComBotActiveError) {
					current = failed(
						"wecom-bot-active",
						"此企业微信机器人已在运行。请使用现有绑定，或在原连接断开后再续授权。",
					);
				} else {
					input.log.warn("WeCom QR bot connection failed");
					current = failed(
						"wecom-socket",
						"企业微信机器人连接失败，请检查机器人的长连接设置后重试。",
					);
				}
				stopSocket();
			});
	}

	return {
		async next(stepSignal) {
			const callSignal = AbortSignal.any([signal, stepSignal]);
			callSignal.throwIfAborted();
			if (current.state === "completed" || current.state === "failed")
				return current;
			if (now() >= expiresAt) {
				stopSocket();
				return EXPIRED;
			}
			if (!displayed) {
				displayed = true;
				return current;
			}
			if (gateway || now() < nextPoll) return current;
			nextPoll = now() + QR_POLL_MS;
			try {
				const query = new URL("/ai/qc/query_result", QR_ORIGIN);
				query.searchParams.set("scode", code);
				const result = (await requestQr(query, callSignal, request)).data;
				callSignal.throwIfAborted();
				errors = 0;
				if (now() >= expiresAt || result?.status === "expired") return EXPIRED;
				if (result?.status === "success") {
					const bot = botCredentials(
						result.bot_info?.botid,
						result.bot_info?.secret,
					);
					if (!bot)
						return failed(
							"wecom-grant",
							"企业微信未返回机器人凭证，请重新扫码确认授权。",
						);
					awaitOwner(bot);
				}
				return current;
			} catch {
				callSignal.throwIfAborted();
				if (++errors >= 3)
					return failed(
						"wecom-qr",
						"企业微信扫码状态获取失败，请检查网络后重试。",
					);
				return current;
			}
		},
		async cancel() {
			abort.abort();
			await socketWork;
		},
	};
}
