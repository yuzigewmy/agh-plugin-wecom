import { describe, expect, it, vi } from "vitest";
import type { ChannelEvent } from "@agnes/plugin-runtime/channel-contract";
import { WeComAdapter } from "../src/adapter.js";
import type { Gateway } from "../src/gateway.js";
import { accountIdFor } from "../src/identity.js";
import { wecomProvider } from "../src/index.js";
import { directEnvelope, downloadAttachments } from "../src/messages.js";
import { startWeComAuth } from "../src/pairing.js";

const bot = { botId: "aibot-registered", secret: "synthetic-no-real-secret" };
const owner = "owner-user";
const accountId = accountIdFor(bot.botId, owner);
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const png = Buffer.from("89504e470d0a1a0a1234", "hex");

function text(
	content: string,
	sender = owner,
	overrides: Record<string, unknown> = {},
) {
	return {
		msgid: "native-message-id",
		aibotid: bot.botId,
		chattype: "single",
		from: { userid: sender },
		msgtype: "text",
		text: { content },
		...overrides,
	};
}

function socketFixture() {
	let onMessage: Parameters<Gateway["start"]>[2] | undefined;
	let onState: Parameters<Gateway["start"]>[3] | undefined;
	const gateway: Gateway = {
		async start(_bot, _signal, message, state) {
			onMessage = message;
			onState = state;
			state("connected");
		},
		stop: vi.fn(),
		sendText: vi.fn(async () => "text-receipt"),
		upload: vi.fn(async () => "media-1"),
		sendMedia: vi.fn(async () => "native-receipt"),
	};
	return {
		gateway,
		emit: (body: unknown) => onMessage?.(body),
		state: (state: Parameters<NonNullable<typeof onState>>[0]) =>
			onState?.(state),
	};
}

function qrFixture() {
	const sock = socketFixture();
	const abort = new AbortController();
	let now = 1_700_000_000_000;
	const request = vi.fn<typeof fetch>(async (value) => {
		const url = new URL(String(value));
		if (url.pathname === "/ai/qc/generate")
			return Response.json({
				data: {
					scode: "synthetic-state",
					auth_url: "https://work.weixin.qq.com/ai/qc/gen?code=fixture",
				},
			});
		expect(url.pathname).toBe("/ai/qc/query_result");
		expect(url.searchParams.get("scode")).toBe("synthetic-state");
		return Response.json({
			data: {
				status: "success",
				bot_info: { botid: bot.botId, secret: bot.secret },
			},
		});
	});
	return {
		...sock,
		abort,
		request,
		advance(ms: number) {
			now += ms;
		},
		start: () =>
			startWeComAuth(
				{ mode: "qr", config: {}, signal: abort.signal, log },
				{
					request,
					createGateway: () => sock.gateway,
					now: () => now,
				},
			),
	};
}

describe("WeCom QR binding", () => {
	it("requires the one-time proof in a single chat of the QR-authorized bot and publishes a stable owner account", async () => {
		const f = qrFixture();
		const flow = await f.start();
		expect(await flow.next(f.abort.signal)).toMatchObject({
			state: "qr",
			qrPayload: expect.stringContaining("work.weixin.qq.com/"),
		});
		const scanned = await flow.next(f.abort.signal);
		expect(scanned).toMatchObject({
			state: "scanned",
			hint: expect.stringMatching(/绑定 [0-9A-HJKMNP-TV-Z]{10}$/),
		});
		if (scanned.state !== "scanned")
			throw new Error("Expected owner challenge");
		const proof = scanned.hint?.match(/绑定 [0-9A-HJKMNP-TV-Z]{10}$/)?.[0];
		if (!proof) throw new Error("Missing owner challenge");
		f.emit(text("ordinary private message", "someone-else"));
		f.emit(text(proof, owner, { aibotid: "unrelated-bot" }));
		f.emit(text(proof, owner, { chattype: "group" }));
		f.emit(text(proof, owner, { chatid: "somebody-else" }));
		const code = proof.slice(-10);
		f.emit(text(code));
		f.emit(text("绑定 " + code.slice(1) + code[0], owner));
		expect(await flow.next(f.abort.signal)).toEqual(scanned);

		f.emit(text(proof.toLowerCase()));
		const done = await flow.next(f.abort.signal);
		expect(done).toEqual({
			state: "completed",
			credentials: { ...bot, ownerUserId: owner },
			accountMeta: { accountId },
		});
		expect(JSON.stringify(done)).not.toContain(proof);
		expect(
			wecomProvider.credentialAccountKey?.({
				...bot,
				ownerUserId: "another-user",
			}),
		).toBe(bot.botId);
		expect(accountIdFor(bot.botId, "another-user")).not.toBe(accountId);
		f.emit(text(proof, "other-user"));
		expect(await flow.next(f.abort.signal)).toEqual(done);
	});

	it("expires on the original deadline and ignores later proof and callbacks after cancellation", async () => {
		const f = qrFixture();
		const flow = await f.start();
		await flow.next(f.abort.signal);
		const scanned = await flow.next(f.abort.signal);
		if (scanned.state !== "scanned") throw new Error("Expected scanned step");
		const proof =
			scanned.hint?.match(/绑定 [0-9A-HJKMNP-TV-Z]{10}$/)?.[0] ?? "";
		f.advance(300_000);
		f.emit(text(proof));
		expect(await flow.next(f.abort.signal)).toMatchObject({ state: "expired" });
		await flow.cancel?.();
		f.emit(text(proof));
		await expect(flow.next(f.abort.signal)).rejects.toThrow();
	});

	it("refuses QR redirects to a different origin", async () => {
		const flow = await startWeComAuth(
			{ mode: "qr", config: {}, signal: new AbortController().signal, log },
			{
				request: async () =>
					Response.json({
						data: { scode: "opaque", auth_url: "https://example.test/foreign" },
					}),
			},
		);
		await expect(
			flow.next(new AbortController().signal),
		).resolves.toMatchObject({ state: "failed", code: "wecom-qr" });
	});
});

describe("WeCom managed adapter", () => {
	async function connected() {
		const socket = socketFixture();
		const events: ChannelEvent[] = [];
		const adapter = new WeComAdapter(
			wecomProvider.manifest,
			socket.gateway,
			async (media) =>
				media.length
					? [{ mime: "image/png", name: "incoming.png", bytes: png }]
					: [],
		);
		expect((await adapter.listChats()).chats).toEqual([]);
		await adapter.connect({
			credentials: { ...bot, ownerUserId: owner },
			signal: new AbortController().signal,
			log,
			onEvent: (event) => {
				events.push(event);
			},
		});
		return { ...socket, adapter, events };
	}

	it("lists exactly the verified owner, filters handshakes and routes text, commands and media through one DM", async () => {
		const f = await connected();
		expect(f.adapter.capabilities().read).toEqual({ chats: true });
		expect((await f.adapter.listChats()).chats).toEqual([
			{ id: owner, chatType: "dm" },
		]);
		f.emit(text("unrelated", "somebody-else"));
		f.emit(text("foreign", owner, { aibotid: "different-bot" }));
		f.emit(text("绑定 2qRt9ABCDE", owner, { msgid: "future-proof" }));
		f.emit(text("2QRT9ABCDE", owner, { msgid: "ordinary-id" }));
		f.emit(text("/status", owner, { msgid: "status-command" }));
		f.emit(
			text("", owner, {
				msgid: "image-event",
				msgtype: "image",
				image: { url: "https://p.qpic.cn/blob" },
			}),
		);
		await vi.waitFor(() => expect(f.events).toHaveLength(3));
		const [ordinary, command, image] = f.events;
		if (!ordinary || !command || !image)
			throw new Error("Missing WeCom events");
		const context = { tenant: "profile", agent: "main" };
		expect(f.adapter.toSession(ordinary, context)).toMatchObject({
			messageId: "ordinary-id",
			content: [{ type: "text", text: "2QRT9ABCDE" }],
			kind: "message",
		});
		const intent = f.adapter.toSession(command, context);
		expect(intent).toMatchObject({
			messageId: "status-command",
			kind: "command",
			command: { name: "status" },
		});
		expect(f.adapter.toSession(image, context)).toMatchObject({
			sessionKey: intent?.sessionKey,
			credential: { accountId, chatId: owner, userId: owner },
			content: [
				{ type: "image", mimeType: "image/png", data: png.toString("base64") },
			],
		});
		await f.adapter.disconnect();
		f.emit(text("late"));
		expect(f.events).toHaveLength(3);
		expect((await f.adapter.listChats()).chats).toEqual([]);
	});

	it("uses the exact bound recipient for text and native media and stops on a changed connection", async () => {
		const f = await connected();
		const target = { chatId: owner, chatType: "dm" as const, accountId };
		const message = {
			blocks: [
				{ kind: "text" as const, markdown: "An image" },
				{
					kind: "file" as const,
					bytes: png,
					name: "../result.png",
					mime: "image/png",
				},
			],
		};
		await expect(
			f.adapter.send({ ...target, chatId: "foreign" }, message),
		).rejects.toThrow("recipient");
		await expect(
			f.adapter.send({ ...target, accountId: "foreign" }, message),
		).rejects.toThrow("recipient");
		expect(f.gateway.upload).not.toHaveBeenCalled();
		await expect(f.adapter.send(target, message)).resolves.toEqual({
			accountId,
			chatId: owner,
			chatType: "dm",
			messageId: "native-receipt",
		});
		expect(f.gateway.sendText).toHaveBeenCalledWith(owner, "An image");
		expect(f.gateway.upload).toHaveBeenCalledWith(png, "result.png", "image");
		expect(f.gateway.sendMedia).toHaveBeenCalledWith(
			owner,
			"image",
			"media-1",
			"result.png",
		);

		vi.mocked(f.gateway.upload).mockImplementationOnce(async () => {
			f.state("reconnecting");
			return "retired-media";
		});
		await expect(f.adapter.send(target, message)).rejects.toThrow(
			"could not be confirmed",
		);
		expect(f.gateway.sendMedia).toHaveBeenCalledTimes(1);
		await f.adapter.disconnect();
	});

	it("restricts downloads to vendor HTTPS and validates image bytes", async () => {
		const download = vi.fn(async () => ({ bytes: png, mime: "image/png" }));
		const signal = new AbortController().signal;
		const from = (url: string) =>
			directEnvelope(
				text("", owner, { msgtype: "image", image: { url } }),
				bot.botId,
			)?.media ?? [];
		await expect(
			downloadAttachments(from("http://p.qpic.cn/x"), signal, download),
		).rejects.toThrow("origin");
		await expect(
			downloadAttachments(
				from("https://p.qpic.cn.example.test/x"),
				signal,
				download,
			),
		).rejects.toThrow("origin");
		expect(download).not.toHaveBeenCalled();
		await expect(
			downloadAttachments(from("https://p.qpic.cn/x"), signal, download),
		).resolves.toMatchObject([{ mime: "image/png", bytes: png }]);
	});
});
