/**
 * Matching rendered text to the Markdown it came from. Rendering drops markup
 * and may add text of its own, so words are paired in order, skipping whatever
 * only one side has.
 */

/** A stretch of characters that's identical in both. */
export interface Pair {
	/** Offset in the rendered text. */
	shown: number;
	/** Offset in the source. */
	source: number;
	length: number;
}

const TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}\p{M}])+/gu;
const LOOK_AHEAD = 60;

const tokens = (s: string) => Array.from(s.matchAll(TOKEN), (m) => ({ text: m[0], at: m.index! }));

export function pairText(shown: string, source: string): Pair[] {
	const a = tokens(shown);
	const b = tokens(source);
	const pairs: Pair[] = [];
	const same = (i: number, j: number) => i < a.length && j < b.length && a[i].text === b[j].text;
	const ends = (i: number, j: number) => i >= a.length || j >= b.length;
	let i = 0;
	let j = 0;
	while (i < a.length && j < b.length) {
		if (!same(i, j)) {
			let found = false;
			for (let d = 1; d <= LOOK_AHEAD && !found; d++) {
				for (let skip = 0; skip <= d; skip++) {
					const x = i + skip;
					const y = j + d - skip;
					// One short word in common proves little; two in a row do.
					if (!same(x, y) || !(a[x].text.length > 5 || same(x + 1, y + 1) || ends(x + 1, y + 1))) continue;
					i = x;
					j = y;
					found = true;
					break;
				}
			}
			if (!found) {
				i++;
				continue;
			}
		}
		pairs.push({ shown: a[i].at, source: b[j].at, length: a[i].text.length });
		i++;
		j++;
	}
	// Take in punctuation that's the same on both sides.
	pairs.forEach((p, n) => {
		const next = pairs[n + 1];
		const isSame = (k: number) => k < shown.length && shown[k] === source[p.source + k - p.shown] && /\S/.test(shown[k]);
		while (isSame(p.shown + p.length) && !(next && (p.shown + p.length >= next.shown || p.source + p.length >= next.source))) p.length++;
	});
	return pairs;
}
