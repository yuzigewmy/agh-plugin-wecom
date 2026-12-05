import type { PluginContextFacets } from "@agnes/plugin-runtime";
import type {
	ChannelConfiguration,
	ChannelProvider,
} from "@agnes/plugin-runtime/channel-contract";
import rawManifest from "./channel.json" with { type: "json" };
import { WeComAdapter } from "./adapter.js";
import { identifier } from "./identity.js";
import { startWeComAuth } from "./pairing.js";

const manifest = rawManifest as ChannelProvider["manifest"];

export const wecomProvider: ChannelProvider = {
	id: manifest.id,
	version: manifest.version,
	manifest,
	startAuth: startWeComAuth,
	credentialAccountKey(credentials) {
		return identifier(credentials.botId) ? credentials.botId : undefined;
	},
	configSchema: { type: "object", properties: {}, additionalProperties: false },
	create() {
		return new WeComAdapter(manifest);
	},
};

export const main = {
	inject: ["profileRuntime", "services", "providers"],
	apply(
		ctx: Pick<PluginContextFacets, "profileRuntime">,
		config: Partial<ChannelConfiguration> = {},
	) {
		if (!ctx.profileRuntime.registerChannel)
			throw new Error("WeCom requires AGH channel bridge API 5.26.0");
		ctx.profileRuntime.registerChannel(wecomProvider, {
			instances: config.instances ?? [],
		});
	},
};
