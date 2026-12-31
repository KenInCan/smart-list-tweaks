/**
 * "Move line up/down" with two independent options:
 *  - withChildren: move a list item together with its nested lines;
 *  - skipBlank: jump over blank lines (they stay where they are).
 * Both off is plain line swapping (CodeMirror's moveLineUp/Down, as in 1.14).
 * Both on is Obsidian's own behavior (1.15+); the caller runs the original command then
 * (with Smart lists on, if leaveUnselected matches the running Obsidian version).
 *  - leaveUnselected: with text selected, nested items below it stay in place (1.15.1).
 */
import { EditorSelection, EditorState } from '@codemirror/state';
import { moveLineDown, moveLineUp } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { blockEnd, indentOf, isBlankLine as isBlank, isListItemLine, isUnselectedChild } from '../utils/listBlocks';
import { quoteDepthOf } from '../utils/listSyntax';

export interface MoveOptions {
	withChildren: boolean;
	skipBlank: boolean;
	/** With nested items along: nested items below a text selection stay in place (1.15.1). */
	leaveUnselected: boolean;
}

interface Span {
	from: number; // first line number
	to: number; // last line number
}

function neighborAbove(state: EditorState, unit: Span, opt: MoveOptions): Span | null {
	let p = unit.from - 1;
	if (opt.skipBlank) while (p >= 1 && isBlank(state, p)) p--;
	if (p < 1) return null;
	if (!opt.withChildren || isBlank(state, p)) return { from: p, to: p };
	// The block that ends at p: walk up to the first line no deeper than the unit's head.
	const head = indentOf(state, unit.from);
	for (let q = p; q >= 1; q--) {
		if (isBlank(state, q) || indentOf(state, q) > head) continue;
		return { from: q, to: p };
	}
	return { from: p, to: p };
}

function neighborBelow(state: EditorState, unit: Span, opt: MoveOptions): Span | null {
	let p = unit.to + 1;
	if (opt.skipBlank) while (p <= state.doc.lines && isBlank(state, p)) p++;
	if (p > state.doc.lines) return null;
	if (!opt.withChildren || isBlank(state, p)) return { from: p, to: p };
	return { from: p, to: blockEnd(state, p) };
}

/**
 * With a text selection: if the moved block reaches below the selection into
 * unselected nested items, returns the last line of the selected part (the
 * selection, plus any continuation text or folded lines right after it).
 * Returns null when the selection covers the whole block.
 */
function selectedPartEnd(state: EditorState, unit: Span, selLast: number): number | null {
	if (!isListItemLine(state, unit.from)) return null;
	const quote = quoteDepthOf(state, unit.from);
	let s = selLast;
	while (s < unit.to && !isUnselectedChild(state, s + 1, quote)) s++;
	return s < unit.to ? s : null;
}

function sliceLines(state: EditorState, span: Span): string {
	return state.doc.sliceString(state.doc.line(span.from).from, state.doc.line(span.to).to);
}

/**
 * Plain one-line swap (1.14). Always counts as handled: at the edge of the document
 * nothing moves, and Obsidian 1.16's own command would unindent the item instead.
 */
function swapLines(view: EditorView, dir: -1 | 1): boolean {
	if (dir < 0) moveLineUp(view);
	else moveLineDown(view);
	return true;
}

export function moveLines(view: EditorView, dir: -1 | 1, opt: MoveOptions): boolean {
	const { state } = view;
	if (!opt.withChildren && !opt.skipBlank) return swapLines(view, dir);
	if (state.readOnly) return false;
	// Several cursors: keep it simple and predictable.
	if (state.selection.ranges.length > 1) return swapLines(view, dir);

	const sel = state.selection.main;
	const first = state.doc.lineAt(sel.from).number;
	const lastLine = state.doc.lineAt(sel.to);
	const selLast = !sel.empty && sel.to === lastLine.from && lastLine.number > first ? lastLine.number - 1 : lastLine.number;
	let last = selLast;
	if (opt.withChildren) {
		for (let k = first; k <= selLast; k++) last = Math.max(last, blockEnd(state, k));
	}
	let unit: Span = { from: first, to: last };
	let other: Span | null;
	const partialTo = opt.withChildren && opt.leaveUnselected && !sel.empty ? selectedPartEnd(state, unit, selLast) : null;
	if (partialTo !== null) {
		// Obsidian 1.15.1: move only the selected lines past one adjacent line
		// (blank or not), leaving the unselected nested items in place.
		unit = { from: first, to: partialTo };
		const p = dir < 0 ? first - 1 : partialTo + 1;
		other = p >= 1 && p <= state.doc.lines ? { from: p, to: p } : null;
	} else {
		other = dir < 0 ? neighborAbove(state, unit, opt) : neighborBelow(state, unit, opt);
	}
	if (!other) return true; // At the edge of the document: nothing to do.

	const [top, bottom] = dir < 0 ? [other, unit] : [unit, other];
	const middle: Span = { from: top.to + 1, to: bottom.from - 1 };
	const midText = middle.from <= middle.to ? sliceLines(state, middle) + '\n' : '';
	const unitText = sliceLines(state, unit);
	const otherText = sliceLines(state, other);

	const from = state.doc.line(top.from).from;
	const to = state.doc.line(bottom.to).to;
	const insert = dir < 0 ? `${unitText}\n${midText}${otherText}` : `${otherText}\n${midText}${unitText}`;
	const unitStartNew = dir < 0 ? from : from + otherText.length + 1 + midText.length;
	const shift = unitStartNew - state.doc.line(unit.from).from;

	view.dispatch(
		state.update({
			changes: { from, to, insert },
			selection: EditorSelection.range(sel.anchor + shift, sel.head + shift),
			scrollIntoView: true,
			userEvent: 'move.line',
		}),
	);
	return true;
}
