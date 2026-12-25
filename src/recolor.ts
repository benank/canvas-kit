import { CanvasNodeLike } from "./canvas";
import { drawingData, DrawingNode, setStrokes } from "./drawing";

/** Apply a colour from Obsidian's palette ("1".."6", a hex colour, or "" for none)
 *  to every stroke of a drawing. */
export function recolor(node: DrawingNode, color: string) {
	const hex = color ? resolve(node, color) : null;
	setStrokes(node, drawingData(node).strokes.map((s) => (s.color === hex ? s : { ...s, color: hex })));
}

function resolve(node: CanvasNodeLike, color: string): string | null {
	const preset = /^[1-6]$/.test(color);
	const value = preset ? getComputedStyle(node.nodeEl!).getPropertyValue(`--canvas-color-${color}`).trim() : color;
	// A bitmap context turns any colour notation into #rrggbb.
	const ctx = node.nodeEl!.ownerDocument.createElement("canvas").getContext("2d")!;
	ctx.canvas.width = ctx.canvas.height = 1;
	ctx.fillStyle = value;
	ctx.fillRect(0, 0, 1, 1);
	const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
	return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}
