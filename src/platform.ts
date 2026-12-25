import { Platform } from "obsidian";

/**
 * True only on iPad. Everything that creates or edits drawings is gated on this;
 * other devices render and select them.
 *
 * Not `Platform.isTablet`: that is a live "at least 600x600" media query, so it
 * turns false in Split View or Stage Manager and is true on Android tablets.
 * An iPhone's user agent always says iPhone; an iPad's says iPad or Macintosh.
 */
export function isIPad(): boolean {
	return Platform.isIosApp && !/iPhone|iPod/.test(navigator.userAgent);
}
