import { CanvasLike, CanvasNodeLike, Point2, Rect } from "../canvas";
import { drawingIn, frameData, FrameData, FrameNode, frameScale, isGroup } from "../drawing";
import { nextShotName, ratioValue, resizeToRatio, standardSize } from "../frames";
import { beforeChange, commitChange } from "../history";
import { Tool } from "../input";
import { applyRatioLock } from "../integration";
import { ToolContext } from "./context";

const GAP = 120; // between frames placed side by side, on full-size frames

export function framesOf(canvas: CanvasLike): FrameNode[] {
	return [...(canvas.nodes?.values() ?? [])].filter(isGroup);
}

export function setFrameData(frame: CanvasNodeLike, change: Partial<FrameData>) {
	const next = { ...frameData(frame), ...change };
	frame.unknownData = { ...frame.unknownData, ckFrame: next };
	applyRatioLock(frame);
}

/** Make a frame, named after the last shot, and select it. */
export function addFrame(canvas: CanvasLike, rect: Rect, ratio: string): FrameNode {
	beforeChange(canvas);
	const label = nextShotName(framesOf(canvas).map((f) => f.label ?? ""));
	const box = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
	const frame = canvas.createGroupNode!({ pos: box, size: box, label, save: false, focus: false }) as FrameNode;
	setFrameData(frame, { ratio });
	commitChange(canvas);
	canvas.selectOnly?.(frame);
	return frame;
}

const overlap = (a: Rect, b: Rect, gap: number) =>
	a.x < b.x + b.width + gap && b.x < a.x + a.width + gap && a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;

/** The nearest place for a box where it doesn't cover a frame, preferring to
 *  carry on a row to the right, then to start one below. */
export function freeSpot(frames: Rect[], want: Rect): Rect {
	const gap = GAP * frameScale(want);
	if (!frames.some((f) => overlap(want, f, 0))) return want;
	const spots: { rect: Rect; cost: number }[] = [];
	const offer = (x: number, y: number, bias: number) => {
		const rect = { ...want, x, y };
		if (frames.some((f) => overlap(rect, f, gap * 0.9))) return;
		spots.push({ rect, cost: Math.hypot(x - want.x, y - want.y) * bias });
	};
	for (const f of frames) {
		offer(f.x + f.width + gap, f.y, 1);
		offer(f.x, f.y + f.height + gap, 1.5);
		offer(f.x - want.width - gap, f.y, 2.5);
		offer(f.x, f.y - want.height - gap, 2.5);
	}
	return spots.sort((a, b) => a.cost - b.cost)[0]?.rect ?? want;
}

/** A frame like this one, to its right (or the next free place). */
export function addNextFrame(canvas: CanvasLike, frame: FrameNode): FrameNode {
	const gap = GAP * frameScale(frame);
	const want = { x: frame.x + frame.width + gap, y: frame.y, width: frame.width, height: frame.height };
	const next = addFrame(canvas, freeSpot(framesOf(canvas), want), frameData(frame).ratio ?? `${frame.width}:${frame.height}`);
	if (frameData(frame).crop === false) setFrameData(next, { crop: false });
	return next;
}

/** `ratio` undefined unlocks the shape. */
export function changeRatio(frame: FrameNode, ratio: string | undefined) {
	const { canvas } = frame;
	beforeChange(canvas);
	const from = frameData(frame).ratio;
	setFrameData(frame, { ratio });
	if (ratio) frame.moveAndResize!({ x: frame.x, y: frame.y, ...resizeToRatio(frame, from, ratio) });
	else frame.aspectRatio = 0;
	commitChange(canvas);
}

export function changeCrop(frame: FrameNode, crop: boolean) {
	const { canvas } = frame;
	beforeChange(canvas);
	setFrameData(frame, { crop });
	const ink = drawingIn(frame);
	if (ink) (canvas as { markDirty?: (n: CanvasNodeLike) => void }).markDirty?.(ink);
	commitChange(canvas);
}

/** Shot numbers in reading order: rows from the top, left to right. Frames with
 *  names of their own keep them. */
export function renumberShots(canvas: CanvasLike, isShot: (label: string) => boolean): number {
	const shots = framesOf(canvas).filter((f) => isShot(f.label ?? ""));
	if (!shots.length) return 0;
	beforeChange(canvas);
	const rows: FrameNode[][] = [];
	for (const f of shots.sort((a, b) => a.y - b.y)) {
		const row = rows[rows.length - 1];
		// Same row if it overlaps the row's first frame by at least half its height.
		if (row && f.y < row[0].y + row[0].height / 2) row.push(f);
		else rows.push([f]);
	}
	const ordered = rows.flatMap((row) => row.sort((a, b) => a.x - b.x));
	ordered.forEach((f, i) => (f as { setLabel?: (s: string) => void }).setLabel?.(`Shot ${i + 1}`));
	commitChange(canvas);
	return ordered.length;
}

/** Tap to place a frame, or drag to size one. The ratio stays locked either way. */
export class FrameTool implements Tool {
	readonly fingers = true;
	private from: Point2 | null = null;
	private rect: Rect | null = null;

	constructor(private ctx: ToolContext) {}

	private get ratio() {
		return this.ctx.settings.frameRatio;
	}

	tap(e: MouseEvent) {
		const { canvas } = this.ctx;
		const at = canvas.posFromEvt!(e);
		const frames = framesOf(canvas);
		// Match the frames already on the board.
		const last = frames[frames.length - 1];
		const scale = last ? frameScale(last) : 1;
		const full = standardSize(this.ratio);
		const width = full.width * scale;
		const height = full.height * scale;
		this.place(freeSpot(frames, { x: at.x - width / 2, y: at.y - height / 2, width, height }));
	}

	down(e: PointerEvent) {
		this.ctx.hideOptions();
		this.from = this.ctx.canvas.posFromEvt!(e);
		this.rect = null;
	}

	move(e: PointerEvent) {
		if (!this.from) return;
		const to = this.ctx.canvas.posFromEvt!(e);
		const ratio = ratioValue(this.ratio) || 16 / 9;
		const width = Math.max(Math.abs(to.x - this.from.x), Math.abs(to.y - this.from.y) * ratio);
		const height = width / ratio;
		this.rect = {
			x: to.x < this.from.x ? this.from.x - width : this.from.x,
			y: to.y < this.from.y ? this.from.y - height : this.from.y, width, height,
		};
		const { x, y } = this.rect;
		this.ctx.live.clear();
		this.ctx.live.outline(
			[{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }], true
		);
	}

	up() {
		const { rect } = this;
		this.cancel();
		if (rect && rect.width >= 50 && rect.height >= 50) this.place(rect);
	}

	cancel() {
		this.from = this.rect = null;
		this.ctx.live.clear();
	}

	private place(rect: Rect) {
		const { canvas } = this.ctx;
		const frame = addFrame(canvas, rect, this.ratio);
		this.ctx.done();
		canvas.selectOnly?.(frame);
		showIfHidden(canvas, frame);
	}
}

/** Move the view only if most of a new frame landed outside it. */
export function showIfHidden(canvas: CanvasLike, frame: FrameNode) {
	const view = canvas.wrapperEl.getBoundingClientRect();
	const a = canvas.posFromEvt!({ clientX: view.left, clientY: view.top });
	const b = canvas.posFromEvt!({ clientX: view.right, clientY: view.bottom });
	const x = frame.x + frame.width / 2;
	const y = frame.y + frame.height / 2;
	if (x < a.x || y < a.y || x > b.x || y > b.y) canvas.zoomToBbox?.(frame.getBBox!());
}
