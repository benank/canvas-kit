import { build } from "esbuild";

/** Bundle one source file and import it, so tests run against the TypeScript. */
export async function load(file) {
	const out = await build({
		entryPoints: [file], bundle: true, format: "esm", write: false, external: ["obsidian"], logLevel: "silent",
	});
	return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].contents).toString("base64"));
}
