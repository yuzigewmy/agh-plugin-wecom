import { createHash } from "node:crypto";

export type BotCredentials = { botId: string; secret: string };
export type ScopedCredentials = BotCredentials & { ownerUserId: string };

const IDENTIFIER = /^[A-Za-z0-9_.@-]{1,256}$/;

export function identifier(value: unknown): value is string {
	return typeof value === "string" && IDENTIFIER.test(value);
}

export function botCredentials(
	botId: unknown,
	secret: unknown,
): BotCredentials | undefined {
	if (
		!identifier(botId) ||
		typeof secret !== "string" ||
		!secret.trim() ||
		secret.length > 4096
	)
		return;
	return { botId, secret };
}

export function scopedCredentials(
	credentials: Record<string, string>,
): ScopedCredentials {
	const bot = botCredentials(credentials.botId, credentials.secret);
	if (!bot || !identifier(credentials.ownerUserId))
		throw new Error("Verified WeCom bot credentials required");
	return { ...bot, ownerUserId: credentials.ownerUserId };
}

export function accountIdFor(botId: string, ownerUserId: string): string {
	return `wecom-${createHash("sha256")
		.update(JSON.stringify([botId, ownerUserId]))
		.digest("hex")
		.slice(0, 32)}`;
}
