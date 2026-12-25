import { CanvasLike, CanvasNodeLike } from "./canvas";
import { frameAt, inkAt, isDrawing, isGroup, zIndexOf } from "./drawing";

const OWN_CLICK =
	".canvas-menu, .canvas-controls, .canvas-card-menu, .canvas-node-resizer, .canvas-node-connection-point, .ck-bar, .ck-pop, .canvas-pencil-bar, .canvas-pencil-subbar, .canvas-kit-search-panel, .canvas-kit-search-btn, .cp-table-root, .canvas-edges";

/**
 * Selecting frames and drawings by tapping them. Obsidian ignores taps on a
 * group's body, and a drawing is mostly empty space, so both are found by
 * position: ink under the finger first, then the frame around it.
 */
export function bindPicking(canvas: CanvasLike, opts: { renameOnTap: boolean }): () => void {
	const wrap = canvas.wrapperEl;
	const abort = new AbortController();
	const listen = { capture: true, signal: abort.signal };
	let down = { x: 0, y: 0, touch: false };

	wrap.addEventListener("pointerdown", (e) => {
		if (e.isPrimary) down = { x: e.clientX, y: e.clientY, touch: e.pointerType !== "mouse" };
	}, listen);

	wrap.addEventListener("click", (e) => {
		const target = e.target as Element | null;
		if (!target?.closest || target.closest(OWN_CLICK)) return;
		// The click that ends a drag or a selection box isn't a tap.
		if (e.isTrusted && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;

		const el = target.closest(".canvas-node");
		const node = el ? nodeFor(canvas, el) : undefined;
		if (node?.isEditing) return;
		if (target.closest(".canvas-group-label")) {
			if (!opts.renameOnTap || canvas.readonly || target.closest('[contenteditable="true"]')) return;
			e.stopPropagation();
			canvas.selectOnly?.(node!);
			// Inside the tap's own event, or iPadOS won't bring up the keyboard.
			node!.focusLabel?.();
			return;
		}

		const at = canvas.posFromEvt!(e);
		const slack = (down.touch ? 10 : 5) / (canvas.scale || 1);
		const ink = inkAt(canvas, at, slack);
		const emptySpace = !node || isGroup(node) || isDrawing(node);
		const pick = ink && (emptySpace || zIndexOf(ink) > zIndexOf(node)) ? ink : emptySpace ? frameAt(canvas, at) : undefined;
		if (!pick) return;
		e.stopPropagation();
		if (e.shiftKey) (canvas as unknown as { toggleSelect: (n: CanvasNodeLike) => void }).toggleSelect(pick);
		else canvas.selectOnly?.(pick);
	}, listen);

	return () => abort.abort();
}

export function nodeFor(canvas: CanvasLike, el: Element): CanvasNodeLike | undefined {
	for (const node of canvas.nodes?.values() ?? []) if (node.nodeEl === el) return node;
	return undefined;
}
