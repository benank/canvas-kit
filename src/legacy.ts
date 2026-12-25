import { CanvasNodeLike } from "./canvas";

/** Showing what Canvas Kit 0.x saved: one-stroke ink, tape, text and tables. */

/**
 * Mount a self-authored SVG string into an element as parsed DOM nodes.
 * Parsed as image/svg+xml, so any markup is data — scripts never execute — and
 * the element keeps the correct SVG namespace. Returns false on a parse error.
 */
export function setSvg(el: HTMLElement, svg: string): boolean {
	const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
	if (!root || root.tagName.toLowerCase() !== "svg") return false;
	el.empty();
	el.appendChild(el.ownerDocument.importNode(root, true));
	return true;
}

/** Frameless ink: re-assert the bare SVG after Obsidian re-renders the node.
 *  The frameless chrome (no border/background/padding, overflow visible) lives in
 *  CSS on `.canvas-pencil-ink`; selection box-shadow is left alone. */
export function enforceInkVisual(el: HTMLElement, text: string) {
	if (/<\s*script/i.test(text)) return;
	const content = el.querySelector<HTMLElement>(".canvas-node-content");
	if (!content) return;
	// Obsidian's markdown renderer may render the svg itself, but buried in
	// padded wrappers — only a bare direct child counts.
	const direct = content.firstElementChild;
	const isBareSvg =
		content.children.length === 1 && direct?.tagName.toLowerCase() === "svg";
	if (!isBareSvg) setSvg(content, text);
}

export function blockDblClick(el: HTMLElement) {
	if (el.dataset.cpNoDbl) return;
	el.dataset.cpNoDbl = "1";
	el.addEventListener(
		"dblclick",
		(e) => {
			e.preventDefault();
			e.stopImmediatePropagation();
		},
		true
	);
}

export function pencilKind(node: CanvasNodeLike): string | undefined {
	const fromData = node.getData?.()?.pencilType;
	if (typeof fromData === "string") return fromData;
	const fromUnknown = node.unknownData?.pencilType;
	return typeof fromUnknown === "string" ? fromUnknown : undefined;
}
