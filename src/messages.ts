import { decryptFile } from "@wecom/aibot-node-sdk";
import {
	safeFetchPublicMedia,
	type Attachment,
	type Block,
	type ChannelMessage,
} from "@agnes/plugin-runtime/channel-contract";
import type { ContentBlock } from "@agnes/protocol";
import type { MediaKind } from "./gateway.js";
import { identifier } from "./identity.js";

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_IMAGES_PER_MESSAGE = 16;
const contentType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;

type RecordValue = Record<string, unknown>;
type MediaRef = {
	url: string;
	aesKey?: string;
	kind: Exclude<MediaKind, "voice">;
};
export type DirectMessage = {
	id: string;
	sender: string;
	type: string;
	text: string;
	media: MediaRef[];
};

function object(value: unknown): RecordValue | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as RecordValue)
		: undefined;
}

function textOf(value: unknown): string {
	const text = object(value)?.content;
	return typeof text === "string" ? text : "";
}

function mediaRef(
	value: unknown,
	kind: MediaRef["kind"],
): MediaRef | undefined {
	const ref = object(value);
	if (typeof ref?.url !== "string") return;
	if (ref.aeskey !== undefined && typeof ref.aeskey !== "string") return;
	return { url: ref.url, kind, ...(ref.aeskey ? { aesKey: ref.aeskey } : {}) };
}

/** A direct route is the verified userid. The documented group-only chatid cannot override it. */
export function directEnvelope(
	raw: unknown,
	botId: string,
): DirectMessage | undefined {
	const body = object(raw);
	if (
		body?.chattype !== "single" ||
		body.aibotid !== botId ||
		!identifier(body.msgid)
	)
		return;
	const sender = object(body.from)?.userid;
	if (
		!identifier(sender) ||
		(body.chatid !== undefined && body.chatid !== "" && body.chatid !== sender)
	)
		return;
	const type = body.msgtype;
	if (typeof type !== "string") return;
	let text = "";
	const media: MediaRef[] = [];
	const append = (value: unknown, kind: MediaRef["kind"]) => {
		const ref = mediaRef(value, kind);
		if (ref) media.push(ref);
	};
	switch (type) {
		case "text":
			text = textOf(body.text);
			break;
		case "voice":
			text = textOf(body.voice);
			break;
		case "image":
		case "file":
		case "video":
			append(body[type], type);
			break;
		case "mixed": {
			const items = object(body.mixed)?.msg_item;
			if (!Array.isArray(items) || items.length > MAX_IMAGES_PER_MESSAGE)
				return;
			text = items
				.map((part) => {
					const row = object(part);
					if (row?.msgtype === "image") append(row.image, "image");
					return row?.msgtype === "text" ? textOf(row.text) : "";
				})
				.filter(Boolean)
				.join("\n");
			break;
		}
		default:
			return;
	}
	return text.trim() || media.length
		? { id: body.msgid, sender, type, text, media }
		: undefined;
}

function mediaUrl(value: string): URL {
	if (value.length > 8192) throw new Error("Invalid WeCom media URL");
	const url = new URL(value);
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		url.port ||
		url.hash ||
		!/(?:^|\.)(?:weixin\.qq\.com|qpic\.cn|qlogo\.cn)$/.test(url.hostname)
	)
		throw new Error("Invalid WeCom media origin");
	return url;
}

function imageMime(
	bytes: Uint8Array,
): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | undefined {
	const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (buffer.subarray(0, 8).toString("hex") === "89504e470d0a1a0a")
		return "image/png";
	if (buffer.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
	if (/^GIF8[79]a$/.test(buffer.toString("ascii", 0, 6))) return "image/gif";
	if (
		buffer.toString("ascii", 0, 4) === "RIFF" &&
		buffer.toString("ascii", 8, 12) === "WEBP"
	)
		return "image/webp";
	return;
}

export function fileName(name: string): string {
	return (
		name
			.split(/[\\/]/u)
			.at(-1)
			?.replace(/[\p{Cc}<>:"|?*]/gu, "_")
			.slice(0, 180)
			.replace(/[. ]+$/, "") || "attachment.bin"
	);
}

export async function downloadAttachments(
	refs: readonly MediaRef[],
	signal: AbortSignal,
	fetchMedia: typeof safeFetchPublicMedia = safeFetchPublicMedia,
): Promise<Attachment[]> {
	const attachments: Attachment[] = [];
	let remaining = MAX_ATTACHMENT_BYTES;
	for (const ref of refs) {
		signal.throwIfAborted();
		if (!remaining) throw new Error("WeCom message exceeds media budget");
		const url = mediaUrl(ref.url);
		const download = await fetchMedia(url.href, {
			maxBytes: remaining + 32,
			signal,
			timeoutMs: 15_000,
		});
		const bytes = ref.aesKey
			? decryptFile(Buffer.from(download.bytes), ref.aesKey)
			: download.bytes;
		signal.throwIfAborted();
		if (!bytes.length || bytes.length > remaining)
			throw new Error("Invalid WeCom media size");
		remaining -= bytes.length;
		const image = imageMime(bytes);
		if (ref.kind === "image" && !image)
			throw new Error("Unsupported WeCom image");
		const mime =
			image ??
			(ref.kind === "video"
				? "video/mp4"
				: contentType.test(download.mime)
					? download.mime
					: "application/octet-stream");
		const ext =
			image?.slice("image/".length) ?? (ref.kind === "video" ? "mp4" : "bin");
		attachments.push({
			name: `attachment-${attachments.length + 1}.${ext}`,
			mime,
			bytes,
			sizeBytes: bytes.length,
		});
	}
	return attachments;
}

export function messageContent(
	text: string,
	attachments: readonly Attachment[],
): ContentBlock[] {
	const result: ContentBlock[] = text.trim()
		? [{ type: "text", text: text.trim() }]
		: [];
	for (const attachment of attachments) {
		if (!attachment.bytes?.length) continue;
		const data = Buffer.from(attachment.bytes).toString("base64");
		if (attachment.mime === "image/png" || attachment.mime === "image/jpeg") {
			result.push({ type: "image", data, mimeType: attachment.mime });
		} else {
			result.push({
				type: "file",
				data,
				name: attachment.name,
				mimeType: attachment.mime,
			});
		}
	}
	return result;
}

export function outboundText(block: Exclude<Block, { kind: "file" }>): string {
	switch (block.kind) {
		case "text":
			return block.markdown;
		case "link":
			return `[${block.title}](${block.url})`;
		case "card":
			return [
				block.title,
				block.body,
				...(block.fields ?? []).map(([key, value]) => `${key}: ${value}`),
			].join("\n");
		case "table":
			return [
				block.title,
				block.columns.join(" | "),
				...block.rows.map((row) => row.join(" | ")),
			]
				.filter(Boolean)
				.join("\n");
		case "approval":
			return [block.title, block.summary, "请在 AGH 中处理此审批。"]
				.filter(Boolean)
				.join("\n");
		case "surface":
			return [block.title, block.body, block.fallbackUrl]
				.filter(Boolean)
				.join("\n");
	}
}

export function outboundMedia(
	message: ChannelMessage,
): Map<Block, { bytes: Buffer; name: string; type: MediaKind }> {
	const files = new Map<
		Block,
		{ bytes: Buffer; name: string; type: MediaKind }
	>();
	for (const block of message.blocks) {
		if (block.kind !== "file") continue;
		if (!block.bytes?.length || block.bytes.length > MAX_ATTACHMENT_BYTES)
			throw new Error("WeCom attachment exceeds 20 MiB or has no local bytes");
		const { mime, bytes } = block;
		const type: MediaKind =
			imageMime(bytes) && bytes.length <= 10 * 1024 * 1024
				? "image"
				: mime === "audio/amr" && bytes.length <= 2 * 1024 * 1024
					? "voice"
					: mime === "video/mp4" && bytes.length <= 10 * 1024 * 1024
						? "video"
						: "file";
		files.set(block, {
			bytes: Buffer.from(bytes),
			name: fileName(block.name),
			type,
		});
	}
	return files;
}
