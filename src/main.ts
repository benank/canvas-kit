import { App, ItemView, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { BUILD } from "build-stamp";
import { BUTTONS } from "./bar";
import { Board } from "./board";
import { CanvasLike, CanvasViewLike } from "./canvas";
import { InputTestModal } from "./diagnostics";
import { EditorHost } from "./editor";
import { SHOT_NAME } from "./frames";
import { CanvasIntegration } from "./integration";
import { isIPad } from "./platform";
import { CanvasKitSettings, mergeSettings } from "./settings";
import { renumberShots } from "./tools/frame";
import { watchForNewBuild } from "./updater";

export default class CanvasKitPlugin extends Plugin implements EditorHost {
	settings: CanvasKitSettings;
	private boards = new Map<CanvasViewLike, Board>();
	private integration = new CanvasIntegration({
		editText: (node) => this.boardOf(node.canvas)?.text.edit(node),
		selectionMenu: (canvas, menuEl) => this.boardOf(canvas)?.editor?.extendSelectionMenu(menuEl),
	});
	private saveTimer = 0;

	async onload() {
		this.settings = mergeSettings((await this.loadData()) as Partial<CanvasKitSettings> | null);
		this.addSettingTab(new CanvasKitSettingTab(this.app, this));
		if (isIPad()) this.addDrawingCommands();

		const attach = () => this.attachBoards();
		this.registerEvent(this.app.workspace.on("layout-change", attach));
		this.registerEvent(this.app.workspace.on("active-leaf-change", attach));
		this.app.workspace.onLayoutReady(() => {
			attach();
			watchForNewBuild(this);
		});
	}

	onunload() {
		for (const board of this.boards.values()) board.destroy();
		this.boards.clear();
		this.integration.unload();
		activeDocument.body.removeClass("ck-ipad");
	}

	private addDrawingCommands() {
		activeDocument.body.addClass("ck-ipad"); // hides the bar ours replaces
		const command = (id: string, name: string, run: (board: Board) => void) =>
			this.addCommand({
				id, name, checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType<CanvasViewLike>(ItemView);
					const board = view && this.boards.get(view);
					if (board && !checking) run(board);
					return !!board;
				},
			});
		for (const { id, label } of BUTTONS) {
			if (id !== "image" && id !== "card" && id !== "done") command(`tool-${id}`, `${label} tool`, (b) => b.editor?.setTool(id));
		}
		command("renumber-shots", "Renumber shots", (b) => {
			const n = renumberShots(b.view.canvas!, (label) => SHOT_NAME.test(label));
			new Notice(n ? `Renumbered ${n} shot${n === 1 ? "" : "s"}.` : "There are no frames named Shot 1, Shot 2, …");
		});
		command("search", "Search canvas", (b) => b.editor?.openSearch());
		this.addCommand({ id: "input-test", name: "Pencil and palm test", callback: () => this.openInputTest() });
	}

	openInputTest() {
		new InputTestModal(this.app, this.manifest.dir!).open();
	}

	private boardOf(canvas: CanvasLike | undefined): Board | undefined {
		for (const [view, board] of this.boards) if (view.canvas === canvas) return board;
		return undefined;
	}

	private attachBoards() {
		const open = new Set(this.app.workspace.getLeavesOfType("canvas").map((leaf) => leaf.view as CanvasViewLike));
		for (const view of open) {
			if (!view.canvas || this.boards.has(view)) continue; // no canvas: the tab isn't loaded yet
			this.integration.attach(view.canvas);
			this.boards.set(view, new Board(this, view));
		}
		for (const [view, board] of this.boards) {
			if (open.has(view)) continue;
			board.destroy();
			this.boards.delete(view);
		}
	}

	/** Batched: picking a few colours in a row shouldn't write a synced file each time. */
	saveSettings() {
		window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => void this.saveData(this.settings), 800);
	}
}

class CanvasKitSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: CanvasKitPlugin) {
		super(app, plugin);
	}

	display() {
		const { containerEl, plugin } = this;
		const { settings } = plugin;
		containerEl.empty();

		if (!isIPad()) {
			containerEl.createEl("p", {
				cls: "setting-item-description",
				text: "Drawing tools are available on iPad. On this device, drawings and frames are shown and can be selected.",
			});
			new Setting(containerEl).setName("Build").setDesc(BUILD);
			return;
		}

		new Setting(containerEl)
			.setName("Steadiness")
			.setDesc("Smooths out shaky lines. Higher is steadier, but the line trails further behind the Pencil.")
			.addSlider((s) =>
				s.setLimits(0, 100, 5).setValue(settings.steadiness * 100).onChange((v) => {
					settings.steadiness = v / 100;
					plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName("Straighten shapes")
			.setDesc("Hold the Pencil still at the end of a stroke to turn it into a clean line, rectangle, triangle or ellipse.")
			.addToggle((t) =>
				t.setValue(settings.snapShapes).onChange((v) => {
					settings.snapShapes = v;
					plugin.saveSettings();
				})
			);
		new Setting(containerEl)
			.setName("Pencil and palm test")
			.setDesc("Records what this iPad reports for your Pencil, palm and keyboard, to tune palm rejection.")
			.addButton((b) => b.setButtonText("Start test").onClick(() => plugin.openInputTest()));
		new Setting(containerEl).setName("Build").setDesc(BUILD);
	}
}
