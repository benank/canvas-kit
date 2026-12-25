import { CanvasLike } from "../canvas";
import { LiveLayer } from "../live";
import { CanvasKitSettings } from "../settings";

/** What every tool gets to work with. */
export interface ToolContext {
	canvas: CanvasLike;
	live: LiveLayer;
	settings: CanvasKitSettings;
	saveSettings(): void;
	/** Back to the select tool, usually with the new thing selected. */
	done(): void;
	/** Close the options popover, if it's open. */
	hideOptions(): void;
}
