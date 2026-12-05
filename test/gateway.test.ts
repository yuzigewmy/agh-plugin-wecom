import { beforeEach, expect, it, vi } from "vitest";
import { WeComGateway } from "../src/gateway.js";

const transport = vi.hoisted(() => ({
	clients: [] as Array<import("node:events").EventEmitter>,
	connect: vi.fn(),
	disconnect: vi.fn(),
	authenticate: true,
}));

vi.mock("@wecom/aibot-node-sdk", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		WSClient: class extends EventEmitter {
			constructor() {
				super();
				transport.clients.push(this);
			}
			connect() {
				transport.connect();
				if (transport.authenticate) this.emit("authenticated");
			}
			disconnect() {
				transport.disconnect();
			}
		},
	};
});

beforeEach(() => {
	transport.clients.length = 0;
	transport.connect.mockClear();
	transport.disconnect.mockClear();
	transport.authenticate = true;
});

const bot = { botId: "same-bot", secret: "synthetic-secret" };
const signal = new AbortController().signal;
const ignore = () => {};

it("reserves the bot before creating a socket and keeps the lease across reconnects", async () => {
	const live = new WeComGateway();
	const probe = new WeComGateway();
	const states = vi.fn();
	transport.authenticate = false;
	try {
		const opened = live.start(bot, signal, ignore, states);
		const incumbent = transport.clients[0];
		if (!incumbent) throw new Error("Expected a connection attempt");
		transport.authenticate = true;
		await expect(probe.start(bot, signal, ignore, ignore)).rejects.toThrow(
			"already active",
		);
		expect(transport.clients).toHaveLength(1);
		expect(transport.connect).toHaveBeenCalledTimes(1);

		incumbent.emit("authenticated");
		await opened;
		incumbent.emit("disconnected");
		expect(states).toHaveBeenLastCalledWith("reconnecting");
		await expect(probe.start(bot, signal, ignore, ignore)).rejects.toThrow(
			"already active",
		);
		expect(transport.clients).toHaveLength(1);

		incumbent.emit("event.disconnected_event");
		expect(states).toHaveBeenLastCalledWith("disconnected");
		await probe.start(bot, signal, ignore, ignore);
		expect(transport.clients).toHaveLength(2);
		expect(transport.disconnect).toHaveBeenCalledTimes(1);
	} finally {
		probe.stop();
		live.stop();
	}
});

it("retains a sanitized auth-expired state and frees the bot after a rejected subscription", async () => {
	const revoked = new WeComGateway();
	const current = new WeComGateway();
	const states = vi.fn();
	transport.authenticate = false;
	try {
		const opened = revoked.start(bot, signal, ignore, states);
		const client = transport.clients[0];
		if (!client) throw new Error("Expected a connection attempt");
		client.emit(
			"error",
			new Error("Authentication failed: never echo this (code: 7)"),
		);
		await expect(opened).rejects.toThrow("WeCom");
		expect(states).toHaveBeenCalledExactlyOnceWith("auth-expired");
		expect(transport.disconnect).toHaveBeenCalledTimes(1);
		transport.authenticate = true;
		await current.start(bot, signal, ignore, ignore);
		expect(transport.clients).toHaveLength(2);
	} finally {
		current.stop();
		revoked.stop();
	}
});
