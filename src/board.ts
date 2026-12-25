import { CanvasNodeLike, CanvasViewLike, isInkNode } from "./canvas";
import { Editor, EditorHost } from "./editor";
import { enforceInkVisual, lockInkAspect } from "./legacy";
import { bindPicking } from "./picking";
import { isIPad } from "./platform";
import { TableHost, TableWidget } from "./table";
import { isPlainText, styleTextNode, TextEditor, unscrollApp } from "./text";

/**
 * One open canvas. On every device it shows what this plugin saves and lets it be
 * selected; on iPad it adds the drawing tools.
 */
export class Board implements TableHost {
	readonly text: TextEditor;
	readonly editor: Editor | null;
	private unbindPicking: () => void;
	private observer: MutationObserver;
	private queued = false;
	private tables = new WeakMap<Element, TableWidget>();

	constructor(host: EditorHost, readonly view: CanvasViewLike) {
		const canvas = view.canvas!;
		this.text = new TextEditor(canvas);
		// The editor listens first, so a click left over from a stroke or a palm
		// never gets as far as selecting something.
		this.editor = isIPad() ? new Editor(host, view, this.text) : null;
		this.unbindPicking = bindPicking(canvas, { renameOnTap: isIPad() });
		// Nodes come and go with undo, sync and scrolling, and get their look
		// before the next paint, so none flashes as a plain card.
		this.observer = new MutationObserver((records) => {
			if (records.some((r) => Array.from(r.addedNodes).some(isNodeEl))) this.refreshSoon();
		});
		this.observer.observe(canvas.wrapperEl, { childList: true, subtree: true });
		this.refreshNodeStyles();
	}

	destroy() {
		this.observer.disconnect();
		this.text.close();
		this.editor?.destroy();
		this.unbindPicking();
	}

	restoreViewportPosition() {
		unscrollApp(this.view.canvas!.wrapperEl);
	}

	private refreshSoon() {
		if (this.queued) return;
		this.queued = true;
		queueMicrotask(() => {
			this.queued = false;
			this.refreshNodeStyles();
		});
	}

	refreshNodeStyles() {
		for (const node of this.view.canvas?.nodes?.values() ?? []) {
			if (!node.nodeEl) continue;
			if (isInkNode(node)) this.styleOldInk(node, node.nodeEl);
			else if (isPlainText(node)) styleTextNode(node);
			else if (node.unknownData?.pencilType === "table") this.styleTable(node, node.nodeEl);
		}
	}

	/** One stroke per node, from Canvas Kit 0.x: show the bare SVG, whatever
	 *  Obsidian's markdown renderer makes of it. */
	private styleOldInk(node: CanvasNodeLike, el: HTMLElement) {
		const text = node.text!;
		el.addClass("canvas-pencil-ink");
		el.toggleClass("canvas-pencil-highlight-ink", /cp-ink-highlight|stroke-opacity=/.test(text));
		enforceInkVisual(el, text);
		lockInkAspect(node, text);
		if (el.dataset.ckWatched) return;
		el.dataset.ckWatched = "1";
		new MutationObserver(() => enforceInkVisual(el, node.text ?? text)).observe(el, { childList: true, subtree: true });
	}

	private styleTable(node: CanvasNodeLike, el: HTMLElement) {
		el.addClasses(["canvas-pencil-plain", "canvas-pencil-table"]);
		const content = el.querySelector<HTMLElement>(".canvas-node-content");
		if (!content) return;
		const table = this.tables.get(content);
		if (table) return table.syncFromNode();
		const made = new TableWidget(this, node, content, el);
		this.tables.set(content, made);
		made.render();
	}
}

const isNodeEl = (n: Node) => n.instanceOf(HTMLElement) && n.hasClass("canvas-node");
