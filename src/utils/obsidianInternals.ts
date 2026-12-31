/**
 * Access to undocumented Obsidian internals, kept in one place.
 * Every accessor fails soft (returns a neutral value) if the internal is missing.
 */
import { App, Editor } from 'obsidian';

interface VaultWithConfig {
	getConfig?: (key: string) => unknown;
}

/** Whether "Settings → Editor → Smart lists" is on. */
export function isSmartListsOn(app: App): boolean {
	const vault = app.vault as unknown as VaultWithConfig;
	return typeof vault.getConfig === 'function' && vault.getConfig('smartIndentList') === true;
}

/**
 * Calls one of Obsidian's own editor routines that are not in the public API, e.g.
 * `newlineAndIndentContinueMarkdownList` (Enter in a list) or `newlineAndIndentOnly`
 * (Shift-Enter in a list). They work whether or not Smart lists is on.
 * Returns false if the routine is not available.
 */
export function callEditorMethod(editor: Editor | undefined, name: string): boolean {
	const fn = (editor as unknown as Record<string, unknown> | undefined)?.[name];
	if (typeof fn !== 'function') return false;
	(fn as () => void).call(editor);
	return true;
}

type EditorCommandCallback = (editor: Editor, ctx: unknown) => unknown;
type EditorCheckCommandCallback = (checking: boolean, editor: Editor, ctx: unknown) => unknown;

/**
 * Replacement for a built-in command. Returns true if it handled the command, false
 * to leave it to Obsidian. With `checking`, only reports whether it would handle it.
 */
export type EditorCommandOverride = (editor: Editor, checking: boolean) => boolean;

interface InternalCommand {
	id: string;
	editorCallback?: EditorCommandCallback;
	editorCheckCallback?: EditorCheckCommandCallback;
}

interface AppWithCommands {
	commands?: { commands?: Record<string, InternalCommand | undefined> };
}

/**
 * Puts `override` in front of a built-in command. Obsidian registers a command with
 * either `editorCallback` or `editorCheckCallback` (the indent commands switched to
 * the latter in 1.16), so both are supported. Returns a function that restores the
 * original callback, or null if the command was not found.
 */
export function overrideEditorCommand(app: App, id: string, override: EditorCommandOverride): (() => void) | null {
	const command = (app as unknown as AppWithCommands).commands?.commands?.[id];
	if (!command) return null;

	// Obsidian prefers editorCheckCallback when a command has both.
	const originalCheck = command.editorCheckCallback;
	if (typeof originalCheck === 'function') {
		const wrapped: EditorCheckCommandCallback = (checking, editor, ctx) =>
			override(editor, checking) || originalCheck(checking, editor, ctx);
		command.editorCheckCallback = wrapped;
		return () => {
			// Only restore if nobody replaced our wrapper in the meantime.
			if (command.editorCheckCallback === wrapped) command.editorCheckCallback = originalCheck;
		};
	}

	const original = command.editorCallback;
	if (typeof original !== 'function') return null;
	const wrapped: EditorCommandCallback = (editor, ctx) => override(editor, false) || original(editor, ctx);
	command.editorCallback = wrapped;
	return () => {
		if (command.editorCallback === wrapped) command.editorCallback = original;
	};
}
