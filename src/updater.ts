import { Notice, Plugin } from "obsidian";
import { BUILD } from "build-stamp";

const POLL_MS = 15_000;

interface PluginManagerLike {
	disablePlugin(id: string): Promise<void>;
	enablePlugin(id: string): Promise<void>;
}

/**
 * Offers to reload the plugin when a newer build has synced into the vault, so
 * trying a build on the iPad doesn't need a trip through Settings.
 */
export function watchForNewBuild(plugin: Plugin) {
	const dir = plugin.manifest.dir;
	if (!dir) return;
	const adapter = plugin.app.vault.adapter;
	let offered = BUILD;

	const check = async () => {
		try {
			const { build } = JSON.parse(await adapter.read(`${dir}/build.json`)) as { build?: string };
			if (!build || build === BUILD || build === offered) return;
			// The files sync independently: wait until the code itself has arrived.
			if (!(await adapter.read(`${dir}/main.js`)).includes(JSON.stringify(build))) return;
			offered = build;
			const notice = new Notice(`Canvas Kit: new build ready (${build}). Tap to load it.`, 0);
			notice.messageEl.addEventListener("click", () => void reload(), { once: true });
		} catch {
			/* no build.json (normal install), or still syncing */
		}
	};

	const reload = async () => {
		const plugins = (plugin.app as unknown as { plugins: PluginManagerLike }).plugins;
		await plugins.disablePlugin(plugin.manifest.id);
		await plugins.enablePlugin(plugin.manifest.id);
		new Notice("Canvas Kit reloaded.");
	};

	plugin.registerInterval(window.setInterval(() => void check(), POLL_MS));
	void check();
}
