import { BBox, CanvasLike, CanvasNodeLike, Point2, Rect } from "./canvas";
import {
	boundsOf, distanceToStroke, Drawing, DRAWING_PREFIX, parseDrawing, serializeDrawing, Stroke, strokeBounds,
	strokePath, transformStroke, UNITS,
} from "./ink";

/**
 * Drawings as canvas nodes. A frame has at most one drawing: a text node with the
 * frame's exact box, linked to it by `ckInk.frame`. Ink outside any frame lives in
 * free drawings that hug their strokes.
 */

const SVG_NS = "http://www.w3.org/2000/svg";
const FREE_PADDING = 4; // canvas units around a free drawing

export type DrawingNode = CanvasNodeLike & Rect & { id: string; text: string; canvas: CanvasLike };
export type FrameNode = CanvasNodeLike & Rect & { id: string; canvas: CanvasLike };

export const isDrawing = (node: CanvasNodeLike | undefined): node is DrawingNode =>
	typeof node?.text === "string" && node.text.startsWith(DRAWING_PREFIX);

export const isGroup = (node: CanvasNodeLike | undefined): node is FrameNode =>
	!!node && node.text === undefined && node.getData?.().type === "group";

/** Per-frame options, saved on the group node. */
export interface FrameData {
	/** A preset such as "16:9", "w:h" for custom, or absent when free. */
	ratio?: string;
	/** Hide ink that runs past the frame. On unless turned off. */
	crop?: boolean;
}

export const frameData = (node: CanvasNodeLike) => (node.unknownData?.ckFrame ?? {}) as FrameData;
const frameIdOf = (node: CanvasNodeLike) => (node.unknownData?.ckInk as { frame?: string } | undefined)?.frame;

export function frameOf(node: DrawingNode): FrameNode | undefined {
	const id = frameIdOf(node);
	const frame = id ? node.canvas.nodes?.get(id) : undefined;
	return isGroup(frame) ? frame : undefined;
}

export function drawingIn(frame: FrameNode): DrawingNode | undefined {
	for (const node of frame.canvas.nodes?.values() ?? []) {
		if (isDrawing(node) && frameIdOf(node) === frame.id) return node;
	}
	return undefined;
}

const contains = (r: Rect, p: Point2) =>
	p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;

/** The innermost frame under a point. */
export function frameAt(canvas: CanvasLike, p: Point2): FrameNode | undefined {
	let best: FrameNode | undefined;
	for (const node of canvas.nodes?.values() ?? []) {
		if (!isGroup(node) || !contains(node, p)) continue;
		if (!best || node.width * node.height < best.width * best.height) best = node;
	}
	return best;
}

export const centreOf = (r: Rect): Point2 => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

/** Everything that belongs to a frame: its drawing, and any item centred in it. */
export function membersOf(frame: FrameNode): CanvasNodeLike[] {
	const out: CanvasNodeLike[] = [];
	for (const node of frame.canvas.nodes?.values() ?? []) {
		if (node === frame) continue;
		if (isDrawing(node) && frameOf(node)) {
			if (frameIdOf(node) === frame.id) out.push(node);
		} else if (contains(frame, centreOf(node as Rect))) {
			const bigger = isGroup(node) && node.width * node.height >= frame.width * frame.height;
			if (!bigger) out.push(node);
		}
	}
	return out;
}

// ---------- reading and writing ----------

const parsed = new WeakMap<CanvasNodeLike, { text: string; drawing: Drawing }>();
/** Drawings changed in memory whose text hasn't been rebuilt yet. */
const unsaved = new Set<DrawingNode>();

export function drawingData(node: DrawingNode): Drawing {
	const hit = parsed.get(node);
	if (hit?.text === node.text) return hit.drawing;
	const drawing = parseDrawing(node.text, hit?.drawing.strokes) ?? { view: { x: 0, y: 0, width: 1, height: 1 }, strokes: [] };
	parsed.set(node, { text: node.text, drawing });
	return drawing;
}

function store(node: DrawingNode) {
	const drawing = drawingData(node);
	node.text = serializeDrawing(drawing);
	parsed.set(node, { text: node.text, drawing });
	unsaved.delete(node);
}

export function setStrokes(node: DrawingNode, strokes: Stroke[]) {
	const drawing = drawingData(node);
	drawing.strokes = strokes;
	if (!frameOf(node)) hugInk(node);
	store(node);
	renderDrawing(node);
}

/** Where a drawing's units sit on the canvas: unit = (canvas - origin) * k. */
export interface Space extends Point2 {
	k: number;
}

export function spaceOf(node: DrawingNode): Space {
	const { view } = drawingData(node);
	const k = view.width / node.width;
	return { x: node.x - view.x / k, y: node.y - view.y / k, k };
}

/** The space of a drawing that createDrawing() would make here. */
export const newSpace = (at: Point2): Space => ({ x: Math.floor(at.x), y: Math.floor(at.y), k: UNITS });

export function convertStroke(s: Stroke, from: Space, to: Space): Stroke {
	if (from.x === to.x && from.y === to.y && from.k === to.k) return s;
	return transformStroke(s, (from.x - to.x) * to.k, (from.y - to.y) * to.k, to.k / from.k);
}

/** Change a drawing on screen only; follow up with setStrokes() to keep it. */
export function previewStrokes(node: DrawingNode, strokes: Stroke[]) {
	drawingData(node).strokes = strokes;
	renderDrawing(node);
}

/** Canvas point -> this drawing's units. */
export function toDrawing(node: DrawingNode, p: Point2): Point2 {
	const { view } = drawingData(node);
	return {
		x: view.x + ((p.x - node.x) * view.width) / node.width,
		y: view.y + ((p.y - node.y) * view.height) / node.height,
	};
}

/** Drawing units per canvas unit (differs from UNITS once a free drawing is scaled). */
const unitsPerCanvas = (node: DrawingNode) => drawingData(node).view.width / node.width;

/** How big a frame is next to a full-size one. Brush sizes follow it. */
export const frameScale = (r: Rect) => Math.sqrt((r.width * r.height) / (1920 * 1080));

/** A box in drawing units -> canvas units. */
export function toCanvasBox(node: DrawingNode, b: BBox): BBox {
	const { view } = drawingData(node);
	const k = node.width / view.width;
	return {
		minX: node.x + (b.minX - view.x) * k, minY: node.y + (b.minY - view.y) * k,
		maxX: node.x + (b.maxX - view.x) * k, maxY: node.y + (b.maxY - view.y) * k,
	};
}

/** Resize a free drawing's box to fit its strokes, without moving any ink. */
function hugInk(node: DrawingNode) {
	const drawing = drawingData(node);
	const ink = boundsOf(drawing.strokes);
	if (!ink) return;
	const k = drawing.view.width / node.width;
	const box = toCanvasBox(node, ink);
	const x = Math.floor(box.minX) - FREE_PADDING;
	const y = Math.floor(box.minY) - FREE_PADDING;
	const rect = {
		x, y, width: Math.ceil(box.maxX) + FREE_PADDING - x, height: Math.ceil(box.maxY) + FREE_PADDING - y,
	};
	const topLeft = toDrawing(node, rect);
	drawing.view = { x: topLeft.x, y: topLeft.y, width: rect.width * k, height: rect.height * k };
	node.moveAndResize!(rect);
}

/** A new, empty drawing for a frame, or a free one starting at a point. */
export function createDrawing(canvas: CanvasLike, frame: FrameNode | undefined, at: Point2): DrawingNode {
	const rect: Rect = frame
		? { x: frame.x, y: frame.y, width: frame.width, height: frame.height }
		: { x: Math.floor(at.x), y: Math.floor(at.y), width: 1, height: 1 };
	const view = { x: 0, y: 0, width: rect.width * UNITS, height: rect.height * UNITS };
	const node = canvas.createTextNode!({
		pos: rect, size: rect, text: serializeDrawing({ view, strokes: [] }), save: false, focus: false,
	}) as DrawingNode;
	node.unknownData = { ...node.unknownData, ckInk: frame ? { frame: frame.id } : {} };
	return node;
}

/** Follow a frame that just moved or changed size. Ink stays put on the canvas
 *  when an edge is dragged; it isn't stretched. */
export function followFrame(frame: FrameNode, before: Rect) {
	const node = drawingIn(frame);
	if (!node) return;
	const resized = frame.width !== before.width || frame.height !== before.height;
	const wasAligned = node.width === before.width && node.height === before.height;
	if (resized && wasAligned) {
		const { view } = drawingData(node);
		const kx = view.width / before.width;
		const ky = view.height / before.height;
		view.x += (frame.x - before.x) * kx;
		view.y += (frame.y - before.y) * ky;
		view.width = frame.width * kx;
		view.height = frame.height * ky;
		unsaved.add(node);
	}
	node.moveAndResize!({ x: frame.x, y: frame.y, width: frame.width, height: frame.height });
}

/** Turn a frame's drawing into a free one (its frame is gone, or it was dragged out). */
function release(node: DrawingNode) {
	node.unknownData = { ...node.unknownData, ckInk: {} };
	hugInk(node);
}

/**
 * Bring drawings and frames back in line. Runs before every save, so whatever
 * moved, resized, pasted or deleted things, the file is always consistent.
 */
export function reconcile(canvas: CanvasLike) {
	for (const node of [...(canvas.nodes?.values() ?? [])]) {
		if (!isDrawing(node)) continue;
		const drawing = drawingData(node);
		if (!drawing.strokes.length) {
			canvas.removeNode?.(node);
			unsaved.delete(node);
			continue;
		}
		const linked = frameIdOf(node) !== undefined;
		const frame = frameOf(node);
		if (linked && !frame) {
			release(node);
			unsaved.add(node);
		} else if (frame) {
			const moved = node.x !== frame.x || node.y !== frame.y;
			const scaled = node.width !== frame.width || node.height !== frame.height;
			if (moved || scaled) {
				// The drawing itself was dragged or resized: apply that to its strokes.
				const box = toCanvasBox(node, boundsOf(drawing.strokes)!);
				const outside =
					box.maxX < frame.x || box.maxY < frame.y ||
					box.minX > frame.x + frame.width || box.minY > frame.y + frame.height;
				if (outside) {
					release(node);
				} else {
					const k = (node.width * UNITS) / drawing.view.width;
					const dx = (node.x - frame.x) * UNITS - drawing.view.x * k;
					const dy = (node.y - frame.y) * UNITS - drawing.view.y * k;
					drawing.strokes = drawing.strokes.map((s) => transformStroke(s, dx, dy, k));
					drawing.view = { x: 0, y: 0, width: frame.width * UNITS, height: frame.height * UNITS };
					node.moveAndResize!({ x: frame.x, y: frame.y, width: frame.width, height: frame.height });
				}
				unsaved.add(node);
			}
		}
		if (unsaved.has(node)) {
			store(node);
			renderDrawing(node);
		}
	}
	for (const node of unsaved) if (canvas.nodes?.get(node.id) !== node && node.canvas === canvas) unsaved.delete(node);
}

/** The closest free drawing with ink within `reach` of a box, so words and
 *  sketches outside frames gather into one layer instead of one per stroke. */
export function freeDrawingNear(canvas: CanvasLike, box: BBox, reach: number): DrawingNode | undefined {
	let best: DrawingNode | undefined;
	let closest = reach;
	for (const node of canvas.nodes?.values() ?? []) {
		if (!isDrawing(node) || frameOf(node)) continue;
		const gap = Math.max(
			node.x - box.maxX, box.minX - (node.x + node.width),
			node.y - box.maxY, box.minY - (node.y + node.height), 0
		);
		if (gap < closest) {
			closest = gap;
			best = node;
		}
	}
	return best;
}

// ---------- picking ----------

/** The topmost drawing with ink within `slack` canvas units of a point. */
export function inkAt(canvas: CanvasLike, p: Point2, slack: number): DrawingNode | undefined {
	let best: DrawingNode | undefined;
	for (const node of canvas.nodes?.values() ?? []) {
		if (!isDrawing(node)) continue;
		const frame = frameOf(node);
		if (frame && frameData(frame).crop !== false && !contains(frame, p)) continue;
		if (best && zIndexOf(best) > zIndexOf(node)) continue;
		const at = toDrawing(node, p);
		const reach = slack * unitsPerCanvas(node);
		if (drawingData(node).strokes.some((s) => distanceToStroke(s, at.x, at.y, reach) <= reach)) best = node;
	}
	return best;
}

export const zIndexOf = (node: CanvasNodeLike) => (node as { zIndex?: number }).zIndex ?? 0;

/** Whether any ink of a drawing touches a canvas-space box. */
export function inkTouches(node: DrawingNode, box: BBox): boolean {
	const a = toDrawing(node, { x: box.minX, y: box.minY });
	const b = toDrawing(node, { x: box.maxX, y: box.maxY });
	return drawingData(node).strokes.some((s) => {
		const r = strokeBounds(s);
		return r.minX <= b.x && r.maxX >= a.x && r.minY <= b.y && r.maxY >= a.y;
	});
}

// ---------- rendering ----------

interface View {
	svg: SVGSVGElement;
	/** Highlighter goes underneath, so it never muddies the lines. */
	under: SVGGElement;
	over: SVGGElement;
	bounds: SVGRectElement;
	paths: Map<Stroke, SVGPathElement>;
}

const views = new WeakMap<CanvasNodeLike, View>();

function createView(doc: Document): View {
	const make = <K extends keyof SVGElementTagNameMap>(tag: K, cls: string) => {
		const el = doc.createElementNS(SVG_NS, tag);
		el.setAttribute("class", cls);
		return el;
	};
	const svg = make("svg", "ck-ink-svg");
	svg.setAttribute("preserveAspectRatio", "none");
	const under = make("g", "ck-ink-under"); // styles.css sets HIGHLIGHT_ALPHA on it
	const over = make("g", "ck-ink-over");
	const bounds = make("rect", "ck-ink-bounds");
	svg.append(under, over, bounds);
	return { svg, under, over, bounds, paths: new Map() };
}

function createPath(doc: Document, s: Stroke): SVGPathElement {
	const el = doc.createElementNS(SVG_NS, "path");
	el.setAttribute("d", strokePath(s));
	if (s.widths) {
		el.setAttribute("class", "ck-fill");
		el.setAttribute("fill", s.color ?? "currentColor");
	} else {
		el.setAttribute("class", "ck-line");
		el.setAttribute("stroke-width", String(s.width));
		el.setAttribute("stroke", s.color ?? "currentColor");
		el.setAttribute("stroke-linecap", "round");
		el.setAttribute("stroke-linejoin", s.shape ? "miter" : "round");
	}
	return el;
}

/** Update a drawing's SVG, reusing the path of every stroke that hasn't changed. */
export function renderDrawing(node: DrawingNode) {
	const host = node.contentEl;
	if (!host) return;
	const drawing = drawingData(node);
	let view = views.get(node);
	if (!view) views.set(node, (view = createView(host.ownerDocument)));
	if (view.svg.parentElement !== host) host.replaceChildren(view.svg);

	const { x, y, width, height } = drawing.view;
	view.svg.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
	const frame = frameOf(node);
	node.nodeEl?.addClass("ck-drawing");
	node.nodeEl?.toggleClass("ck-in-frame", !!frame);
	node.nodeEl?.toggleClass("ck-cropped", !!frame && frameData(frame).crop !== false);
	node.aspectRatio = node.width / node.height;

	const old = view.paths;
	const next = new Map<Stroke, SVGPathElement>();
	let under = 0;
	let over = 0;
	for (const s of drawing.strokes) {
		const el = old.get(s) ?? createPath(host.ownerDocument, s);
		next.set(s, el);
		const parent = s.brush === "highlighter" ? view.under : view.over;
		const index = s.brush === "highlighter" ? under++ : over++;
		if (parent.children[index] !== el) parent.insertBefore(el, parent.children[index] ?? null);
	}
	while (view.under.children.length > under) view.under.lastElementChild!.remove();
	while (view.over.children.length > over) view.over.lastElementChild!.remove();
	view.paths = next;

	const ink = boundsOf(drawing.strokes);
	if (ink) {
		if (node.nodeEl?.hasClass("ck-cropped")) {
			ink.minX = Math.max(ink.minX, x);
			ink.minY = Math.max(ink.minY, y);
			ink.maxX = Math.max(ink.minX, Math.min(ink.maxX, x + width));
			ink.maxY = Math.max(ink.minY, Math.min(ink.maxY, y + height));
		}
		view.bounds.setAttribute("x", String(ink.minX));
		view.bounds.setAttribute("y", String(ink.minY));
		view.bounds.setAttribute("width", String(ink.maxX - ink.minX));
		view.bounds.setAttribute("height", String(ink.maxY - ink.minY));
	}
}

/** Hide strokes that are being dragged on an overlay, or show them all again. */
export function hideStrokes(node: DrawingNode, hidden: Set<Stroke>) {
	for (const [s, el] of views.get(node)?.paths ?? []) el.toggleClass("ck-hidden", hidden.has(s));
}
