/**
 * What Obsidian's own list handling does in the running version. Used to decide
 * when the plugin can leave a key or command to Obsidian unchanged.
 */
import { requireApiVersion } from 'obsidian';

/** Obsidian's indent refuses to go more than one level deeper (Smart lists on, 1.15.1+). */
export function obsidianLimitsIndentDepth(smartListsOn: boolean): boolean {
	return smartListsOn && requireApiVersion('1.15.1');
}

/**
 * Obsidian's indent and move-line leave nested items below a text selection in
 * place (Smart lists on, 1.15.1+).
 */
export function obsidianLeavesUnselectedChildren(smartListsOn: boolean): boolean {
	return smartListsOn && requireApiVersion('1.15.1');
}
