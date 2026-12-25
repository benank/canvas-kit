import { CanvasLike, CanvasNodeLike, isInkNode } from "./canvas";
import { Patches } from "./patch";
import { patchZoomHelpers, patchZoomLimits } from "./zoom";

type ContentNode = CanvasNodeLike & { updateBreakpoint: (showContent: boolean) => void };

/**
 * Hooks into Obsidian's canvas classes. The classes aren't exported, so each is
 * patched through the first instance that turns up, and restored on unload.
 */
export class CanvasIntegration {
	private patches = new Patches();
	private patched = new Set<object>();

	attach(canvas: CanvasLike) {
		const proto = Object.getPrototypeOf(canvas) as CanvasLike;
		if (this.isNew(proto)) this.patchCanvasClass(canvas, proto);
		for (const node of canvas.nodes?.values() ?? []) this.patchNodeClass(node);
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

	private patchCanvasClass(canvas: CanvasLike, proto: CanvasLike) {
		patchZoomLimits(this.patches);
		patchZoomHelpers(this.patches, canvas);
		const patchNodeClass = (node: CanvasNodeLike) => this.patchNodeClass(node);
		this.patches.wrap(proto, "addNode", (original) => function (this: CanvasLike, node: CanvasNodeLike) {
			patchNodeClass(node);
			original!.call(this, node);
		});
	}

	private patchNodeClass(node: CanvasNodeLike) {
		const proto = Object.getPrototypeOf(node) as CanvasNodeLike;
		if (!this.isNew(proto)) return;
		if (node.getData?.().type === "text") this.patchTextNodeClass(proto as ContentNode);
	}

	private patchTextNodeClass(proto: ContentNode) {
		// Zoomed out past 0.3x, Obsidian swaps text nodes for a grey icon. Keep
		// drawings and captions, or a storyboard overview would show nothing.
		this.patches.wrap(proto, "updateBreakpoint", (original) => function (this: ContentNode, show) {
			original.call(this, show || isInkNode(this) || this.unknownData?.pencilType === "text");
		});
	}
}
