/**
 * Places in a note's text that ink holds on to. An anchor is an offset plus, on
 * disk, the words around it, so it can be found again after the text was edited
 * somewhere the plugin wasn't watching.
 */

export interface Quote {
	before: string;
	after: string;
}

export interface Anchor {
	pos: number;
	/** 1 holds on to the character after it (a start), -1 to the one before (an end). */
	side: 1 | -1;
	/** The words it was at, while they're missing from the note. */
	lost?: Quote;
}

const CONTEXT = 24;
/** Fewer matching characters than this could be anywhere. */
const ENOUGH = 8;
const A_FEW = 4;

export const quoteAt = (text: string, pos: number): Quote => ({
	before: text.slice(Math.max(0, pos - CONTEXT), pos), after: text.slice(pos, pos + CONTEXT),
});

export interface Found {
	pos: number;
	/** The text it held on to is there too, and not only what was on its other side. */
	held: boolean;
}

/**
 * The place whose surroundings match a quote best, or null if none is convincing.
 * With `loose`, for a small part of the text, a few letters of what was held on
 * to will do.
 */
export function findQuote(
	text: string, quote: Quote, side: 1 | -1, hint: number, start = 0, end = text.length, loose = false
): Found | null {
	const { before, after } = quote;
	const full = before.length + after.length;
	if (!full) return null;
	let best = -1;
	let bestScore = 0;
	let held = false;
	const consider = (pos: number) => {
		if (pos < start || pos > end) return;
		let ahead = 0;
		let behind = 0;
		while (ahead < after.length && text[pos + ahead] === after[ahead]) ahead++;
		while (behind < before.length && text[pos - 1 - behind] === before[before.length - 1 - behind]) behind++;
		const own = side > 0 ? ahead >= Math.min(A_FEW, after.length) : behind >= Math.min(A_FEW, before.length);
		if (loose && !own) return;
		const score = ahead + behind + (own ? 0.5 : 0);
		if (score > bestScore || (score === bestScore && Math.abs(pos - hint) < Math.abs(best - hint))) {
			best = pos;
			bestScore = score;
			held = own;
		}
	};
	// Whichever side of the place was edited, the other may still be intact.
	const length = loose ? A_FEW : 10;
	for (const [core, shift] of [[after.slice(0, length), 0], [before.slice(-length), Math.min(length, before.length)]] as const) {
		if (!core.trim()) continue;
		for (let i = text.indexOf(core, Math.max(0, start - shift)); i >= 0 && i <= end; i = text.indexOf(core, i + 1)) {
			consider(i + shift);
		}
	}
	return bestScore >= Math.min(full, loose ? A_FEW : Math.max(ENOUGH, full * 0.4)) ? { pos: best, held } : null;
}

/** Move anchors from one version of a note's text to the next. */
export function trackAnchors(anchors: Anchor[], was: string, now: string) {
	if (was === now) return;
	const most = Math.min(was.length, now.length);
	let same = 0;
	while (same < most && was[same] === now[same]) same++;
	let tail = 0;
	while (tail < most - same && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++;
	const shift = now.length - was.length;
	for (const a of anchors) {
		if (a.lost) {
			// Perhaps the edit was an undo, or a paste, that brought its words back.
			const found = findQuote(now, a.lost, a.side, a.pos, same, now.length - tail);
			if (found?.held) {
				a.pos = found.pos;
				delete a.lost;
				continue;
			}
		}
		const held = a.side > 0 ? a.pos : a.pos - 1;
		if (held < same || !was.length) continue;
		if (held >= was.length - tail) {
			a.pos += shift;
			continue;
		}
		const quote = a.lost ?? quoteAt(was, a.pos);
		// Within the part that was edited, a few matching letters are enough.
		const near = a.lost ? null : findQuote(now, quote, a.side, a.pos, same, now.length - tail, true);
		const found = a.lost || near?.held ? near : findQuote(now, quote, a.side, a.pos);
		if (found?.held) {
			a.pos = found.pos;
		} else {
			a.pos = Math.min(Math.max(a.pos, same), now.length - tail);
			a.lost = quote;
		}
	}
	for (const a of anchors) a.pos = Math.max(0, Math.min(now.length, a.pos));
}

/** Check a saved anchor against the note as it is now. */
export function settleAnchor(a: Anchor, quote: Quote, text: string) {
	const here = quoteAt(text, a.pos);
	if (here.before === quote.before && here.after === quote.after) return;
	const found = findQuote(text, quote, a.side, a.pos);
	if (found) a.pos = found.pos;
	if (!found?.held) a.lost = quote;
	a.pos = Math.max(0, Math.min(text.length, a.pos));
}
