import { App, ItemView, MarkdownView, Notice, Plugin, PluginSettingTab, Setting } from "obsidian";
import { BUILD } from "build-stamp";
import { BUTTONS, isAction } from "./bar";
import { Board } from "./board";
import { CanvasLike, CanvasViewLike } from "./canvas";
import { InputTestModal } from "./diagnostics";
import { EditorHost } from "./editor";
import { SHOT_NAME } from "./frames";
import { CanvasIntegration } from "./integration";
import { noteInkExtension, NotePage } from "./notes/page";
import { InkStore } from "./notes/store";
import { isIPad } from "./platform";
import { CanvasKitSettings, mergeSettings } from "./settings";
import { renumberShots } from "./tools/frame";
import { watchForNewBuild } from "./updater";

export default class CanvasKitPlugin extends Plugin implements EditorHost {
	settings: CanvasKitSettings;
	store: InkStore;
	private boards = new Map<CanvasViewLike, Board>();
	private pages = new Map<MarkdownView, NotePage>();
	private integration = new CanvasIntegration({
		editText: (node) => this.boardOf(node.canvas)?.text.edit(node),
		selectionMenu: (canvas, menuEl) => this.boardOf(canvas)?.editor?.extendSelectionMenu(menuEl),
		historyChanged: (canvas) => this.boardOf(canvas)?.editor?.historyChanged(),
	});
	private saveTimer = 0;

	async onload() {
		this.settings = mergeSettings((await this.loadData()) as Partial<CanvasKitSettings> | null);
		this.addSettingTab(new CanvasKitSettingTab(this.app, this));
		if (isIPad()) this.addDrawingCommands();

		this.store = new InkStore(this.app, this.settings, () => this.saveSettings());
		this.registerDomEvent(document, "visibilitychange", () => document.hidden && this.store.flush());
		this.registerEditorExtension(noteInkExtension);
		this.addNoteCommands();

		const attach = () => {
			this.attachBoards();
			this.attachPages();
		};
		this.registerEvent(this.app.workspace.on("layout-change", attach));
		this.registerEvent(this.app.workspace.on("active-leaf-change", attach));
		this.registerEvent(this.app.workspace.on("file-open", attach));
		this.app.workspace.onLayoutReady(() => {
			for (const event of this.store.events()) this.registerEvent(event);
			attach();
			watchForNewBuild(this);
		});
	}

	onunload() {
		for (const board of this.boards.values()) board.destroy();
		this.boards.clear();
		for (const page of this.pages.values()) page.destroy();
		this.pages.clear();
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
			if (!isAction(id)) command(`tool-${id}`, `${label} tool`, (b) => b.editor?.setTool(id));
		}
		command("renumber-shots", "Renumber shots", (b) => {
			const n = renumberShots(b.view.canvas!, (label) => SHOT_NAME.test(label));
			new Notice(n ? `Renumbered ${n} shot${n === 1 ? "" : "s"}.` : "There are no frames named Shot 1, Shot 2, …");
		});
		command("search", "Search canvas", (b) => b.editor?.openSearch());
		this.addCommand({ id: "input-test", name: "Pencil and palm test", callback: () => this.openInputTest() });
	}

	/** Another device changed a setting, such as where the ink folder is. */
	async onExternalSettingsChange() {
		Object.assign(this.settings, mergeSettings((await this.loadData()) as Partial<CanvasKitSettings> | null));
		this.store.reload();
	}

	private addNoteCommands() {
		const command = (id: string, name: string, can: (page: NotePage) => boolean, run: (page: NotePage) => void) =>
			this.addCommand({
				id, name, checkCallback: (checking) => {
					const view = this.app.workspace.getActiveViewOfType(MarkdownView);
					const page = view && this.pages.get(view);
					if (!page || !can(page)) return false;
					if (!checking) run(page);
					return true;
				},
			});
		if (isIPad()) command("draw-on-note", "Draw on this note", () => true, (p) => p.toggleDrawing());
		command("delete-note-ink", "Delete all ink in this note", (p) => p.marks.length > 0, (p) => p.removeAll());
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

	private attachPages() {
		const open = new Set(this.app.workspace.getLeavesOfType("markdown").map((leaf) => leaf.view));
		for (const view of open) {
			if (!(view instanceof MarkdownView)) continue; // the tab isn't loaded yet
			const page = this.pages.get(view);
			if (page) page.refresh();
			else this.pages.set(view, new NotePage(this, view));
		}
		for (const [view, page] of this.pages) {
			if (open.has(view)) continue;
			page.destroy();
			this.pages.delete(view);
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
