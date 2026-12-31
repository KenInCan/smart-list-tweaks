/**
 * Replaces the behavior of built-in editor commands while keeping their IDs,
 * names and hotkeys. The originals are restored when the plugin unloads.
 */
import { EditorView } from '@codemirror/view';
import { Editor } from 'obsidian';
import type SmartListTweaksPlugin from '../main';
import { handlesIndent, indentAction } from './indent';
import { moveLines } from './moveLine';
import { isSmartListsOn, overrideEditorCommand } from '../utils/obsidianInternals';
import { obsidianLeavesUnselectedChildren } from '../utils/obsidianBehavior';

/**
 * Returns true if it handled the command, false to run the original.
 * With `checking`, only reports whether it would handle it.
 */
type Handler = (view: EditorView, checking: boolean) => boolean;

function cmOf(editor: Editor): EditorView | undefined {
	const cm = (editor as unknown as { cm?: unknown }).cm;
	return cm instanceof EditorView ? cm : undefined;
}

export function patchBuiltInCommands(plugin: SmartListTweaksPlugin): void {
	const s = () => plugin.settings;
	const smartOn = () => isSmartListsOn(plugin.app);

	const move = (dir: -1 | 1): Handler => (view, checking) => {
		const opt = {
			withChildren: s().moveWithChildren,
			skipBlank: s().moveSkipBlankLines,
			leaveUnselected: s().moveLeaveUnselected,
		};
		// Both on = Obsidian's own list-aware move (1.15+), as long as the 1.15.1
		// selection behavior also matches. With Smart lists off, Obsidian's
		// command is plain line swapping, so our version is used.
		const smart = smartOn();
		if (opt.withChildren && opt.skipBlank && smart && opt.leaveUnselected === obsidianLeavesUnselectedChildren(smart)) {
			return false;
		}
		return checking || moveLines(view, dir, opt);
	};
	const indent = (dir: 1 | -1): Handler => (view, checking) =>
		checking
			? handlesIndent(view.state, dir, plugin.indentOptions(), smartOn())
			: indentAction(view, dir, plugin.indentOptions(), smartOn());

	const patches: Array<[string, Handler]> = [
		['editor:swap-line-up', move(-1)],
		['editor:swap-line-down', move(1)],
		['editor:indent-list', indent(1)],
		['editor:unindent-list', indent(-1)],
	];

	const missing: string[] = [];
	for (const [id, handler] of patches) {
		const restore = overrideEditorCommand(plugin.app, id, (editor, checking) => {
			const view = cmOf(editor);
			return !!view && handler(view, checking);
		});
		if (restore) plugin.register(restore);
		else missing.push(id);
	}
	if (missing.length) {
		console.warn(`[smart-list-tweaks] Built-in commands not found, left unchanged: ${missing.join(', ')}`);
	}
}
