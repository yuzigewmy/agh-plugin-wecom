import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(await readFile(join(root, "src/channel.json"), "utf8"));
const icon = await readFile(join(root, "assets/wecom.png"));
if (icon.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
	throw new Error("Invalid WeCom brand PNG");
manifest.icon = "data:image/png;base64," + icon.toString("base64");
if (manifest.icon.length > 32768) throw new Error("WeCom icon exceeds the channel manifest limit");

const bundle = await build({
	absWorkingDir: root,
	entryPoints: ["src/index.ts"],
	outfile: "dist/index.mjs",
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node24",
	metafile: true,
	plugins: [
		{
			name: "channel-icon",
			setup(builder) {
				builder.onLoad({ filter: /[\\/]src[\\/]channel\.json$/ }, () => ({
					contents: JSON.stringify(manifest),
					loader: "json",
				}));
			},
		},
	],
	external: ["@agnes/plugin-runtime/channel-contract", "@agnes/protocol"],
	banner: {
		js: "import { createRequire as loadRequire } from 'node:module'; const require = loadRequire(import.meta.url);",
	},
});
const packages = new Map();
for (const input of Object.keys(bundle.metafile.inputs)) {
	let directory = dirname(resolve(root, input));
	while (directory !== dirname(directory)) {
		let manifest;
		try {
			manifest = JSON.parse(
				await readFile(join(directory, "package.json"), "utf8"),
			);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
			directory = dirname(directory);
			continue;
		}
		if (directory !== root && !packages.has(manifest.name)) {
			const file = (await readdir(directory))
				.sort()
				.find((name) => /^(license|copying)(?:\.|$)/i.test(name));
			packages.set(manifest.name, {
				version: manifest.version,
				type: manifest.license,
				text: file ? await readFile(join(directory, file), "utf8") : "",
			});
		}
		break;
	}
}

const notices = [
	"AGH WeCom channel plugin. Copyright 2026 Agnes contributors. Apache-2.0.",
	"Based on the Agnes Code WeCom adapter design. Copyright 2026 Agnes contributors.",
	"See PROVENANCE.md for the original implementation and vendor contracts.",
	"WeCom logo from Agnes Code. Brand rights belong to their respective owner.",
	...[...packages.entries()]
		.sort(([a], [b]) => a.localeCompare(b, "en"))
		.map(
			([name, { version, type, text }]) =>
				`\n--- ${name}@${version} (${type}) ---\n${text.trimEnd()}`,
		),
];
await mkdir(join(root, "dist"), { recursive: true });
await writeFile(join(root, "NOTICE"), notices.join("\n") + "\n");
await writeFile(
	join(root, "dist/channel.json"),
	JSON.stringify(manifest, null, 2) + "\n",
);
await writeFile(
	join(root, "dist/build-info.json"),
	JSON.stringify(
		{
			node: process.version,
			apiRange: "^5.26.0",
			bridge: "host-owned",
			bundled: [...packages.keys()].sort(),
		},
		null,
		2,
	) + "\n",
);
