import { Tool } from "../input";
import { nodeAt } from "../picking";
import { isPlainText, TextEditor } from "../text";
import { ToolContext } from "./context";

/** Tap anywhere to type there, or tap existing text to change it. */
export class TextTool implements Tool {
	readonly fingers = true;

	constructor(private ctx: ToolContext, private editor: TextEditor) {}

	tap(e: MouseEvent) {
		const { canvas } = this.ctx;
		const node = nodeAt(canvas, e, 0);
		if (node && isPlainText(node)) {
			this.ctx.done();
			this.editor.edit(node);
			return;
		}
		// 4% of the view's height: comfortable to read at any zoom.
		const size = (canvas.wrapperEl.clientHeight * 0.04) / (canvas.scale || 1);
		const at = canvas.posFromEvt!(e);
		this.ctx.done();
		this.editor.create({ x: at.x, y: at.y - size * 0.6 }, Math.max(1, Math.round(size)));
	}

	down() {}
	move() {}
	up() {}
	cancel() {}
}
