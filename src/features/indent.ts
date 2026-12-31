/**
 * Indent / unindent: line by line (Obsidian 1.14, or 1.15 with Smart lists off),
 * or block by block with nested items (Obsidian 1.15 with Smart lists on).
 */
import { ChangeSpec, EditorSelection, EditorState, Line, countColumn } from '@codemirror/state';
import { getIndentUnit, indentString, indentUnit } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { blockEnd, indentOf, isBlankLine, isListItemLine, isUnselectedChild } from '../utils/listBlocks';
import { hasPreviousSibling, isListItem, quoteDepthOf, selectionTouchesListItem } from '../utils/listSyntax';
import { obsidianLeavesUnselectedChildren, obsidianLimitsIndentDepth } from '../utils/obsidianBehavior';

type LineChange = (line: Line, changes: ChangeSpec[]) => void;

/**
 * Depth limit (Obsidian 1.15.1): in each selection range, the first list item
 * must have an item at the same level above it, or the whole range is left as is.
 * Returns a per-range checker; call it with each line number the range changes.
 */
function depthGuard(state: EditorState, limit: boolean, exempt: ReadonlySet<number> = new Set()) {
	let checked = false;
	return (lineNo: number): boolean => {
		if (!limit || checked || !isListItem(state, lineNo)) return true;
		checked = true;
		// An item left in place by an earlier selection range is not checked (as in Obsidian).
		return exempt.has(lineNo) || hasPreviousSibling(state, lineNo);
	};
}

function changeSelectedLines(state: EditorState, f: LineChange, limitDepth = false) {
	let lastLine = -1;
	return state.changeByRange((range) => {
		const changes: ChangeSpec[] = [];
		const allowed = depthGuard(state, limitDepth);
		for (let pos = range.from; pos <= range.to; ) {
			const line = state.doc.lineAt(pos);
			if (line.number > lastLine && (range.empty || range.to > line.from)) {
				if (!allowed(line.number)) return { range };
				f(line, changes);
				lastLine = line.number;
			}
			pos = line.to + 1;
		}
		const set = state.changes(changes);
		return {
			changes,
			range: EditorSelection.range(set.mapPos(range.anchor, 1), set.mapPos(range.head, 1)),
		};
	});
}

const QUOTE_PREFIX_RE = /^[\s>]+/;

/** Position right after the blockquote markers ("> > ") of a line. */
function afterQuotes(line: Line): number {
	const m = QUOTE_PREFIX_RE.exec(line.text);
	if (!m) return line.from;
	let i = m[0].lastIndexOf('>');
	if (i === -1) return line.from;
	if (m[0].charAt(i + 1) === ' ') i++;
	return line.from + i + 1;
}

function indentOp(state: EditorState): LineChange {
	const unit = state.facet(indentUnit);
	return (line, changes) => {
		changes.push({ from: afterQuotes(line), insert: unit });
	};
}

function dedentAt(state: EditorState, line: Line, pos: number, changes: ChangeSpec[]) {
	const ws = /^[ \t]*/.exec(line.text.substring(pos - line.from))?.[0] ?? '';
	if (!ws) return;
	const cols = countColumn(ws, state.tabSize);
	const target = indentString(state, Math.max(0, cols - getIndentUnit(state)));
	let same = 0;
	while (same < ws.length && same < target.length && ws.charCodeAt(same) === target.charCodeAt(same)) same++;
	changes.push({ from: pos + same, to: pos + ws.length, insert: target.slice(same) });
}

function dedentOp(state: EditorState): LineChange {
	return (line, changes) => {
		const m = QUOTE_PREFIX_RE.exec(line.text);
		if (!m) return;
		const prefix = m[0];
		const firstQuote = prefix.indexOf('>');
		if (firstQuote > 0) {
			// Whitespace before the blockquote marker: remove it.
			changes.push({ from: line.from, to: line.from + firstQuote, insert: '' });
			return;
		}
		if (prefix === '> ') return;
		let lastQuote = prefix.lastIndexOf('>');
		if (lastQuote !== -1 && prefix.charAt(lastQuote + 1) === ' ') lastQuote++;
		dedentAt(state, line, line.from + lastQuote + 1, changes);
	};
}

function run(view: EditorView, spec: ReturnType<EditorState['changeByRange']>, userEvent: string): boolean {
	view.dispatch(view.state.update(spec, { userEvent }));
	return true;
}

/** Indent only the current / selected lines (Obsidian 1.14, or 1.15 with Smart lists off). */
export function indentLines(view: EditorView, limitDepth = false): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	return run(view, changeSelectedLines(state, indentOp(state), limitDepth), 'input.indent');
}

export function unindentLines(view: EditorView): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	return run(view, changeSelectedLines(state, dedentOp(state)), 'delete.dedent');
}

interface BlockOptions {
	/** Never indent more than one level deeper than the item above (1.15.1). */
	limitDepth?: boolean;
	/** With a text selection, nested items below it stay in place (1.15.1). */
	leaveUnselected?: boolean;
}

/**
 * Like Obsidian 1.15 with Smart lists on: a list item is indented together with
 * its nested lines. `canMove` decides per item (unindent skips items already at
 * the left edge, whose nested lines are then handled one by one).
 */
function changeBlocks(
	state: EditorState,
	f: LineChange,
	canMove: (lineNo: number) => boolean,
	opt: BlockOptions = {},
) {
	// Lines already changed (by this or an earlier range), and items left in place.
	const done = new Set<number>();
	const left = new Set<number>();
	return state.changeByRange((range) => {
		const changes: ChangeSpec[] = [];
		const allowed = depthGuard(state, !!opt.limitDepth, left);
		const toLine = state.doc.lineAt(range.to);
		const last = !range.empty && range.to === toLine.from && toLine.number > 1 ? toLine.number - 1 : toLine.number;
		for (let c = state.doc.lineAt(range.from).number; c <= last; ) {
			if (done.has(c)) {
				c++;
				continue;
			}
			if (!allowed(c)) return { range };
			if (!isListItemLine(state, c)) {
				f(state.doc.line(c), changes);
				done.add(c++);
			} else if (canMove(c)) {
				const end = blockEnd(state, c);
				const quote = quoteDepthOf(state, c);
				for (let n = c; n <= end; n++) {
					if (opt.leaveUnselected && !range.empty && n > last && isUnselectedChild(state, n, quote)) {
						left.add(n);
						n = blockEnd(state, n);
						continue;
					}
					if (!isBlankLine(state, n)) f(state.doc.line(n), changes);
					done.add(n);
				}
				c = end + 1;
			} else c++;
		}
		const set = state.changes(changes);
		return {
			changes,
			range: EditorSelection.range(set.mapPos(range.anchor, 1), set.mapPos(range.head, 1)),
		};
	});
}

export function indentBlocks(view: EditorView, opt: BlockOptions = {}): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	return run(view, changeBlocks(state, indentOp(state), () => true, opt), 'input.indent');
}

export function unindentBlocks(view: EditorView): boolean {
	const { state } = view;
	if (state.readOnly) return false;
	return run(view, changeBlocks(state, dedentOp(state), (n) => indentOf(state, n) > 0), 'delete.dedent');
}

export interface IndentOptions {
	/** Move nested items along (1.15). */
	withChildren: boolean;
	/** Never indent an item more than one level deeper than the item above (1.15.1). */
	limitDepth: boolean;
	/** With nested items along: nested items below a text selection stay in place (1.15.1). */
	leaveUnselected: boolean;
}

/**
 * Whether Obsidian's own indent matches the 1.15.1 switches. Both only affect
 * indenting, not unindenting, and "leave unselected" only matters with nested items.
 */
function obsidianIndentMatches(opt: IndentOptions, smartListsOn: boolean): boolean {
	return (
		opt.limitDepth === obsidianLimitsIndentDepth(smartListsOn) &&
		(!opt.withChildren || opt.leaveUnselected === obsidianLeavesUnselectedChildren(smartListsOn))
	);
}

/**
 * Whether the plugin does the indenting itself. False where Obsidian's own handling
 * already does what the settings ask:
 *   Smart lists on  + with nested items -> Obsidian (1.15 block indent)
 *   Smart lists off + line only         -> Obsidian (line indent)
 * as long as the 1.15.1 switches also match, and outside lists, where both behave the same.
 */
export function handlesIndent(state: EditorState, dir: 1 | -1, opt: IndentOptions, smartListsOn: boolean): boolean {
	if (state.readOnly) return false;
	const matches = dir < 0 || obsidianIndentMatches(opt, smartListsOn);
	if (opt.withChildren === smartListsOn && matches) return false;
	return selectionTouchesListItem(state);
}

/**
 * Tab / Shift-Tab / Mod-] / Mod-[ and the "Indent list" commands.
 * Returns false to leave the key or command to Obsidian (see handlesIndent).
 */
export function indentAction(view: EditorView, dir: 1 | -1, opt: IndentOptions, smartListsOn: boolean): boolean {
	if (!handlesIndent(view.state, dir, opt, smartListsOn)) return false;
	if (opt.withChildren) {
		return dir > 0
			? indentBlocks(view, { limitDepth: opt.limitDepth, leaveUnselected: opt.leaveUnselected })
			: unindentBlocks(view);
	}
	return dir > 0 ? indentLines(view, opt.limitDepth) : unindentLines(view);
}
