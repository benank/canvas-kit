import { BBox, CanvasData, CanvasLike, CanvasNodeLike, DragHandlers, isInkNode, Rect } from "./canvas";
import {
	centreOf, drawingIn, followFrame, FrameData, frameData, FrameNode, frameOf, inkTouches, isDrawing, isGroup,
	membersOf, reconcile, renderDrawing, zIndexOf,
} from "./drawing";
import { nextShotName, ratioValue, SHOT_NAME } from "./frames";
import { recolor } from "./recolor";
import { Patches } from "./patch";
import { isPlainText } from "./text";
import { patchZoomHelpers, patchZoomLimits } from "./zoom";

type ContentNode = CanvasNodeLike & {
	updateBreakpoint: (showContent: boolean) => void;
	setText: (text: string) => void;
	render: () => void;
	isEditable: () => boolean;
	setColor: (color: string, preview?: boolean) => void;
};

type CanvasInternals = CanvasLike & {
	markDirty: (node: CanvasNodeLike) => void;
	hitTestNode: (p: { x: number; y: number }, padding?: number) => CanvasNodeLike | null;
	getSelectionData: (selection?: Set<CanvasNodeLike>) => CanvasData;
	cloneData: (data: CanvasData, offset?: { x: number; y: number }) => CanvasData;
	nodeInteractionLayer?: { setTarget: (node: CanvasNodeLike | null) => void };
};

/** Stands in for the markdown view, so Obsidian never parses a drawing as markdown. */
const NO_MARKDOWN = { set() {}, load() {}, unload() {} };

const rectOf = (n: Rect): Rect => ({ x: n.x, y: n.y, width: n.width, height: n.height });
const isFramedDrawing = (n: CanvasNodeLike | null | undefined) => !!n && isDrawing(n) && !!frameOf(n);

export interface IntegrationHooks {
	editText(node: CanvasNodeLike): void;
	/** Obsidian has just built the menu for the current selection. */
	selectionMenu(canvas: CanvasLike, menuEl: HTMLElement): void;
	/** There's something else to undo or redo. */
	historyChanged(canvas: CanvasLike): void;
}

/**
 * Hooks into Obsidian's canvas classes. The classes aren't exported, so each is
 * patched through the first instance that turns up, and restored on unload.
 */
export class CanvasIntegration {
	private patches = new Patches();
	private patched = new Set<object>();

	constructor(private hooks: IntegrationHooks) {}

	attach(canvas: CanvasLike) {
		const proto = Object.getPrototypeOf(canvas) as CanvasLike;
		if (this.isNew(proto)) this.patchCanvasClass(canvas as CanvasInternals, proto as CanvasInternals);
		for (const node of canvas.nodes?.values() ?? []) {
			this.patchNodeClass(node);
			// Drawings that Obsidian rendered as markdown before the plugin loaded.
			if (isDrawing(node)) {
				(node as unknown as { unloadChild?: () => void }).unloadChild?.();
				(canvas as CanvasInternals).markDirty(node);
			} else if (isGroup(node)) {
				applyRatioLock(node);
			}
		}
	}

	unload() {
		this.patches.restore();
		this.patched.clear();
	}

	private isNew(proto: object): boolean {
		if (this.patched.has(proto)) return false;
		this.patched.add(proto);
		return true;
	}

	private patchCanvasClass(canvas: CanvasInternals, proto: CanvasInternals) {
		const { patches, hooks } = this;
		patchZoomLimits(patches);
		patchZoomHelpers(patches, canvas);

		const patchNodeClass = (node: CanvasNodeLike) => this.patchNodeClass(node);
		patches.wrap(proto, "addNode", (original) => function (this: CanvasLike, node) {
			patchNodeClass(node);
			original!.call(this, node);
		});

		patches.wrap(proto, "requestSave", (original) => function (this: CanvasLike, pushHistory) {
			reconcile(this);
			original!.call(this, pushHistory);
		});

		patches.wrap(proto, "updateHistoryUI", (original) => function (this: CanvasLike) {
			original?.call(this);
			hooks.historyChanged(this);
		});

		// What moves with a frame. Obsidian only takes items that are entirely
		// inside; here an item belongs to the frame its centre is in. The frame's
		// own drawing is left out: it follows the frame directly.
		patches.wrap(proto, "getContainingNodes", (original) => function (this: CanvasLike, box) {
			const found: CanvasNodeLike[] = original!.call(this, box);
			const frame = frameWithBox(found, box);
			if (!frame) return found;
			return [frame, ...membersOf(frame).filter((n) => !isFramedDrawing(n))];
		});

		// A frame's drawing covers the whole frame, so hovering would always hit it.
		patches.wrap(proto, "hitTestNode", (original) => function (this: CanvasInternals, p, padding = 0) {
			const hit = original.call(this, p, padding);
			if (!isFramedDrawing(hit)) return hit;
			const around = { minX: p.x - padding, minY: p.y - padding, maxX: p.x + padding, maxY: p.y + padding };
			return this.getIntersectingNodes!(around)
				.filter((n: CanvasNodeLike) => !isFramedDrawing(n))
				.sort((a, b) => zIndexOf(b) - zIndexOf(a))[0] ?? null;
		});

		// Dragging a selection box picks a drawing only if it touches the ink.
		let marquee = false;
		patches.wrap(proto, "getIntersectingNodes", (original) => function (this: CanvasLike, box) {
			const found: CanvasNodeLike[] = original!.call(this, box);
			return marquee ? found.filter((n) => !isDrawing(n) || inkTouches(n, box)) : found;
		});
		patches.wrap(proto, "handleDragToSelect", (original) => function (this: CanvasInternals, e, extend, before) {
			const drag = original!.call(this, e, extend, before);
			const move = drag.move;
			return {
				...drag,
				move: (ev) => {
					marquee = true;
					try {
						move?.(ev);
					} finally {
						marquee = false;
					}
				},
			};
		});

		// Copying a frame copies what's in it.
		patches.wrap(proto, "getSelectionData", (original) => function (this: CanvasInternals, selection) {
			const all = new Set(selection ?? this.selection);
			for (const node of [...all]) {
				if (isGroup(node)) for (const member of membersOf(node)) all.add(member);
			}
			return original.call(this, all);
		});
		patches.wrap(proto, "cloneData", (original) => function (this: CanvasInternals, data, offset) {
			const oldIds = data.nodes.map((n) => n.id as string);
			const cloned = original.call(this, data, offset);
			relinkClones(this, cloned, oldIds);
			return cloned;
		});

		patches.wrap(proto, "deleteSelection", (original) => function (this: CanvasLike) {
			// Frames made here behave like Figma's: their contents go with them.
			if (!this.readonly) {
				for (const node of [...(this.selection ?? [])]) {
					if (!isGroup(node) || !node.unknownData?.ckFrame) continue;
					for (const member of membersOf(node)) this.removeNode!(member);
				}
			}
			original!.call(this);
		});

		if (canvas.menu) this.patchMenuClass(canvas.menu);

		// Corner handles for a frame's drawing would sit on the frame's corners.
		const layer = canvas.nodeInteractionLayer;
		if (layer) {
			const layerProto = Object.getPrototypeOf(layer) as NonNullable<typeof layer>;
			patches.wrap(layerProto, "setTarget", (original) => function (this: unknown, node: CanvasNodeLike | null) {
				original.call(this as typeof layer, isFramedDrawing(node) ? null : node);
			});
		}
	}

	private patchMenuClass(menu: NonNullable<CanvasLike["menu"]>) {
		const proto = Object.getPrototypeOf(menu) as typeof menu;
		if (!this.isNew(proto)) return;
		const { hooks } = this;
		this.patches.wrap(proto, "render", (original) => function (this: typeof menu, rebuild) {
			original.call(this, rebuild);
			if (!rebuild || !this.menuEl.childElementCount) return;
			const before = this.menuEl.childElementCount;
			hooks.selectionMenu(this.canvas, this.menuEl);
			if (this.menuEl.childElementCount !== before) original.call(this, false); // centre it again
		});
	}

	private patchNodeClass(node: CanvasNodeLike) {
		const proto = Object.getPrototypeOf(node) as CanvasNodeLike;
		if (!this.isNew(proto)) return;
		const type = node.getData?.().type;
		if (type === "text") this.patchTextNodeClass(proto as ContentNode);
		else if (type === "group") this.patchGroupNodeClass(proto);
	}

	private patchTextNodeClass(proto: ContentNode) {
		const { patches } = this;
		this.patchEditing(proto);
		// Colouring a drawing changes its strokes, so later ones can differ.
		patches.wrap(proto, "setColor", (original) => function (this: ContentNode, color, preview) {
			if (isDrawing(this)) recolor(this, color);
			else original.call(this, color, preview);
		});
		// Zoomed out past 0.3x, Obsidian swaps text nodes for a grey icon. Keep
		// drawings and captions, or a storyboard overview would show nothing.
		patches.wrap(proto, "updateBreakpoint", (original) => function (this: ContentNode, show) {
			const keep = isDrawing(this) || isInkNode(this) || isPlainText(this);
			original.call(this, show || keep);
		});
		patches.wrap(proto, "render", (original) => function (this: ContentNode) {
			const drawing = isDrawing(this);
			if (drawing) this.child = NO_MARKDOWN;
			original.call(this);
			if (drawing) renderDrawing(this);
		});
		patches.wrap(proto, "setText", (original) => function (this: ContentNode, text) {
			const changed = this.text !== text;
			original.call(this, text);
			if (changed && isDrawing(this)) (this.canvas as CanvasInternals).markDirty(this);
		});
	}

	/** Never open the source of a drawing or a table in the text editor. */
	private patchEditing(proto: ContentNode) {
		const { patches, hooks } = this;
		const noSource = (node: CanvasNodeLike) =>
			isDrawing(node) || isInkNode(node) || node.unknownData?.pencilType === "table";
		patches.wrap(proto, "isEditable", (original) => function (this: ContentNode) {
			return !noSource(this) && original.call(this);
		});
		patches.wrap(proto, "startEditing", (original) => function (this: ContentNode, ...args) {
			if (noSource(this)) return;
			if (isPlainText(this)) hooks.editText(this);
			else original!.apply(this, args);
		});
	}

	private patchGroupNodeClass(proto: CanvasNodeLike) {
		const { patches } = this;
		patches.wrap(proto, "moveAndResize", (original) => function (this: CanvasNodeLike, rect) {
			const before = rectOf(this as Rect);
			original!.call(this, rect);
			followFrame(this as FrameNode, before);
		});
		patches.wrap(proto, "setData", (original) => function (this: CanvasNodeLike, data) {
			const crop = frameData(this).crop;
			original!.call(this, data);
			applyRatioLock(this);
			if (frameData(this).crop !== crop) {
				const ink = drawingIn(this as FrameNode);
				if (ink) (this.canvas as CanvasInternals).markDirty(ink);
			}
		});
	}
}

/** Obsidian resets a group's aspect ratio whenever its data is set. */
export function applyRatioLock(node: CanvasNodeLike) {
	const ratio = ratioValue(frameData(node).ratio);
	if (ratio) node.aspectRatio = ratio;
}

function frameWithBox(nodes: CanvasNodeLike[], box: BBox): FrameNode | undefined {
	return nodes.find(
		(n): n is FrameNode =>
			isGroup(n) && n.x === box.minX && n.y === box.minY &&
			n.x + n.width === box.maxX && n.y + n.height === box.maxY
	);
}

/** Point copied drawings at the copied frame, and give copied shots new numbers. */
function relinkClones(canvas: CanvasLike, data: CanvasData, oldIds: string[]) {
	const newId = new Map(oldIds.map((id, i) => [id, data.nodes[i].id as string]));
	const taken = [...(canvas.nodes?.values() ?? [])].map((n) => n.label ?? "");
	const shots = data.nodes
		.filter((n) => (n.ckFrame as FrameData | undefined) && SHOT_NAME.test(String(n.label)))
		.sort((a, b) => centreOf(a as unknown as Rect).x - centreOf(b as unknown as Rect).x);
	for (const shot of shots) taken.push((shot.label = nextShotName(taken)));
	for (const node of data.nodes) {
		const link = node.ckInk as { frame?: string } | undefined;
		// Replaced, not edited: the object is shared with the original's data.
		if (link?.frame) node.ckInk = { frame: newId.get(link.frame) ?? "" };
	}
}
