import { CanvasNodeLike } from "./canvas";

/** Showing the ink and tape that Canvas Kit 0.x saved, one stroke per node. */

/** Every element ink and washi tape were ever saved with (some tape is a CSS pattern in a div). */
const SHAPES = new Set(["svg", "g", "path", "rect", "circle", "defs", "pattern", "clippath", "image", "foreignobject", "div"]);

/**
 * Mount a self-authored SVG string into an element as parsed DOM nodes.
 * Parsed as image/svg+xml, so any markup is data — scripts never execute — and
 * the element keeps the correct SVG namespace. Returns false on a parse error.
 */
function setSvg(el: HTMLElement, svg: string): boolean {
	const root = new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;
	if (!root || root.tagName.toLowerCase() !== "svg") return false;
	// A shared canvas file is someone else's markup: keep the shapes only.
	for (const node of [root, ...Array.from(root.querySelectorAll("*"))]) {
		if (!SHAPES.has(node.tagName.toLowerCase())) { node.remove(); continue; }
		for (const a of Array.from(node.attributes)) {
			const link = /href$/i.test(a.name) && !/^data:image\/(png|jpe?g|webp|gif)/i.test(a.value);
			if (link || /^on/i.test(a.name)) node.removeAttribute(a.name);
		}
	}
	el.empty();
	el.appendChild(el.ownerDocument.importNode(root, true));
	return true;
}

/** Frameless ink: re-assert the bare SVG after Obsidian re-renders the node.
 *  The frameless chrome (no border/background/padding, overflow visible) lives in
 *  CSS on `.canvas-pencil-ink`; selection box-shadow is left alone. */
export function enforceInkVisual(el: HTMLElement, text: string) {
	const content = el.querySelector<HTMLElement>(".canvas-node-content");
	if (!content) return;
	// Obsidian's markdown renderer may render the svg itself, but buried in
	// padded wrappers — only a bare direct child counts.
	const direct = content.firstElementChild;
	const isBareSvg =
		content.children.length === 1 && direct?.tagName.toLowerCase() === "svg";
	if (!isBareSvg) setSvg(content, text);
}

/** Resizing keeps a stroke's proportions. */
export function lockInkAspect(node: CanvasNodeLike, text: string) {
	const box = text.match(/viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/);
	const ratio = Number(box?.[1]) / Number(box?.[2]);
	if (ratio > 0 && isFinite(ratio)) node.aspectRatio = ratio;
}
