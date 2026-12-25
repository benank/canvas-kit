import { ItemView, TFile } from "obsidian";

/**
 * The parts of Obsidian's canvas this plugin relies on. None of it is public API;
 * names and behaviour were read from Obsidian 1.14.4.
 */

export interface Point2 {
	x: number;
	y: number;
}

export interface Rect extends Point2 {
	width: number;
	height: number;
}

export interface BBox {
	minX: number;
	minY: number;
	maxX: number;
	maxY: number;
}

export interface CanvasNodeLike {
	id?: string;
	nodeEl?: HTMLElement;
	containerEl?: HTMLElement;
	contentEl?: HTMLElement;
	labelEl?: HTMLElement;
	canvas?: CanvasLike;
	text?: string;
	label?: string;
	color?: string;
	x?: number;
	y?: number;
	width?: number;
	height?: number;
	/** 0 = free resize; otherwise native corner resizing keeps width / height. */
	aspectRatio?: number;
	isEditing?: boolean;
	child?: unknown;
	startEditing?: () => void;
	focusLabel?: () => void;
	getData?: () => Record<string, unknown>;
	setData?: (data: Record<string, unknown>) => void;
	getBBox?: () => BBox;
	moveTo?: (p: Point2) => void;
	moveAndResize?: (r: Rect) => void;
	/** Fields Obsidian doesn't know are kept here and written back on save. */
	unknownData?: Record<string, unknown>;
}

/** What Obsidian's drag helpers return: callbacks for the rest of the gesture. */
export interface DragHandlers {
	move?: (e: PointerEvent) => void;
	end?: (e: PointerEvent) => void;
	cancel?: () => void;
	cleanup?: () => void;
}

export interface CanvasData {
	nodes: Record<string, unknown>[];
	edges: Record<string, unknown>[];
}

export interface CanvasLike {
	wrapperEl: HTMLElement;
	canvasEl?: HTMLElement;
	cardMenuEl?: HTMLElement;
	canvasRect?: { cx: number; cy: number; width: number; height: number };
	menu?: { canvas: CanvasLike; menuEl: HTMLElement; containerEl: HTMLElement; render: (rebuild?: boolean) => void };
	readonly?: boolean;
	isDragging?: boolean;
	nodes?: Map<string, CanvasNodeLike>;
	posFromEvt?: (evt: { clientX: number; clientY: number }) => Point2;
	posFromClient?: (p: Point2) => Point2;
	posCenter?: () => Point2;
	setDragging?: (dragging: boolean) => void;
	/** Obsidian leaves the viewport alone until this time (ms since epoch). */
	pauseAnimation?: number;
	createTextNode?: (opts: {
		pos: Point2;
		size?: { width: number; height: number };
		text?: string;
		save?: boolean;
		focus?: boolean;
	}) => CanvasNodeLike | undefined;
	createGroupNode?: (opts: {
		pos: Point2;
		size: { width: number; height: number };
		label?: string;
		save?: boolean;
		focus?: boolean;
	}) => CanvasNodeLike | undefined;
	createFileNode?: (opts: {
		pos: Point2;
		size?: { width: number; height: number };
		file: TFile;
		subpath?: string;
		save?: boolean;
		focus?: boolean;
	}) => CanvasNodeLike | undefined;
	addNode?: (node: CanvasNodeLike) => void;
	removeNode?: (node: CanvasNodeLike) => void;
	requestSave?: (pushHistory?: boolean) => void;
	/** Obsidian's debounced history push (250ms); .run() flushes it immediately. */
	requestPushHistory?: { run?: () => void };
	deselectAll?: () => void;
	selectOnly?: (node: CanvasNodeLike) => void;
	toggleSelect?: (node: CanvasNodeLike) => void;
	selectAll?: (nodes?: Iterable<CanvasNodeLike>) => void;
	deleteSelection?: () => void;
	selection?: Set<CanvasNodeLike>;
	handleSelectionDrag?: (
		e: PointerEvent,
		el: HTMLElement | null,
		node?: CanvasNodeLike
	) => DragHandlers | undefined;
	handleDragToSelect?: (e: PointerEvent, extend: boolean, before: Set<CanvasNodeLike>) => DragHandlers;
	zoomToBbox?: (bbox: BBox) => void;
	// Viewport + history internals (used for touch pan/zoom and gesture undo).
	setViewport?: (x: number, y: number, zoom: number) => void;
	panBy?: (dx: number, dy: number) => void;
	markViewportChanged?: () => void;
	x?: number;
	y?: number;
	zoom?: number;
	tZoom?: number;
	scale?: number;
	undo?: () => void;
	redo?: () => void;
	getData?: () => CanvasData;
	importData?: (data: CanvasData, replace?: boolean) => Set<CanvasNodeLike> | undefined;
	history?: { data: unknown[]; current: number };
	pushHistory?: (data: unknown) => void;
	/** Runs after every change to the history. */
	updateHistoryUI?: () => void;
	getIntersectingNodes?: (bbox: BBox) => CanvasNodeLike[];
	getContainingNodes?: (bbox: BBox) => CanvasNodeLike[];
}

export interface CanvasViewLike extends ItemView {
	canvas?: CanvasLike;
}

/** Class on the SVG text of drawings made by Canvas Kit 0.x: one node per stroke. */
export const INK_MARK = "cp-ink";

/** True for one-stroke nodes made by Canvas Kit 0.x (marker, highlighter, tape). */
export function isInkNode(node: CanvasNodeLike): boolean {
	const t = node.text;
	return typeof t === "string" && t.startsWith("<svg") && t.includes(INK_MARK);
}
