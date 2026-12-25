import { CanvasLike } from "./canvas";

/** Call before the first change: on a canvas that has never been edited, undo
 *  would otherwise have nothing to go back to. */
export function beforeChange(canvas: CanvasLike) {
	if (canvas.history && !canvas.history.data.length) canvas.pushHistory?.(canvas.getData!());
}

/** Save, as one undo step of its own rather than merged with what follows. */
export function commitChange(canvas: CanvasLike) {
	canvas.requestSave?.();
	canvas.requestPushHistory?.run?.();
}

/** Obsidian keeps no steps for a canvas until its first change. */
export const canStep = ({ history }: CanvasLike) => ({
	undo: !!history && history.current > 0,
	redo: !!history && history.current < history.data.length - 1,
});

/** Undo or redo, including a change so recent that Obsidian hasn't recorded it. */
export function stepHistory(canvas: CanvasLike, direction: "undo" | "redo") {
	if (canvas.readonly) return;
	canvas.requestPushHistory?.run?.();
	canvas[direction]?.();
}
