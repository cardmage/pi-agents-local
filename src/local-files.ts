import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export interface ContextFile {
	path: string;
	content: string;
}

/** A local file and the loaded context file it accompanies. */
export interface LocalAddition {
	sibling: ContextFile;
	local: ContextFile;
}

/** The local files of a directory, in the order they are added. */
export type LocalFileLoader = (dir: string) => readonly ContextFile[];

/** The local file names, in the order a directory's local files are added. */
export const LOCAL_FILE_NAMES = ["AGENTS.local.md", "CLAUDE.local.md"] as const;

/** The context file names Pi discovers; a local file is only loaded next to one of these. */
const CONTEXT_FILE_NAME = /^(?:AGENTS(?:\.override)?|CLAUDE)\.md$/i;

/** Read the local file `name` in `dir`. Throws when the file exists but cannot be read. */
export function readLocalFile(dir: string, name: string): ContextFile | undefined {
	const path = join(dir, name);
	if (!existsSync(path) || !statSync(path).isFile()) return undefined;
	return { path, content: readFileSync(path, "utf-8").replace(/^\uFEFF/, "") };
}

/** The path with symlinks resolved, so that one file reached through two paths compares equal. */
function realPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/**
 * Insert each directory's local files right after the context file Pi loaded from it.
 * A local file is left out when the list already has it: the same file, also when reached
 * through another path (a symlink), or a file with the same content (a hard link or a copy).
 * Does not modify `contextFiles`.
 */
export function withLocalFiles(
	contextFiles: readonly ContextFile[],
	load: LocalFileLoader,
): { files: ContextFile[]; added: LocalAddition[] } {
	const presentPaths = new Set(contextFiles.map((file) => realPath(file.path)));
	const presentContents = new Set(contextFiles.map((file) => file.content));
	const files: ContextFile[] = [];
	const added: LocalAddition[] = [];
	for (const file of contextFiles) {
		files.push(file);
		if (!CONTEXT_FILE_NAME.test(basename(file.path))) continue;
		for (const local of load(dirname(file.path))) {
			const localRealPath = realPath(local.path);
			if (presentPaths.has(localRealPath) || presentContents.has(local.content)) continue;
			presentPaths.add(localRealPath);
			presentContents.add(local.content);
			files.push(local);
			added.push({ sibling: file, local });
		}
	}
	return { files, added };
}

/** How Pi renders one context file inside the `project_context` section. */
function renderInstructions({ path, content }: ContextFile): string {
	return `<project_instructions path="${path}">\n${content}\n</project_instructions>`;
}

/**
 * Add local files to a prompt that an earlier `before_agent_start` handler already froze
 * as text (by returning `systemPrompt`), which no longer follows `contextFiles`.
 * A local file is skipped when its sibling's block is not in the text.
 */
export function patchFrozenPrompt(prompt: string, added: readonly LocalAddition[]): string {
	let patched = prompt;
	// Per sibling path: the block its next local file goes after, so that several local files
	// of one sibling keep their order.
	const anchors = new Map<string, string>();
	for (const { sibling, local } of added) {
		const localBlock = renderInstructions(local);
		if (!patched.includes(localBlock)) {
			const anchor = anchors.get(sibling.path) ?? renderInstructions(sibling);
			const start = patched.indexOf(anchor);
			if (start === -1) continue;
			const end = start + anchor.length;
			patched = `${patched.slice(0, end)}\n\n${localBlock}${patched.slice(end)}`;
		}
		anchors.set(sibling.path, localBlock);
	}
	return patched;
}
