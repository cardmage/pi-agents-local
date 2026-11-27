import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, type TestContext } from "node:test";
import { type ContextFile, LOCAL_FILE_NAMES, type LocalFileLoader, patchFrozenPrompt, readLocalFile, withLocalFiles } from "../src/local-files.ts";

const block = ({ path, content }: ContextFile) => `<project_instructions path="${path}">\n${content}\n</project_instructions>`;

/** The local files of `dir` as they are on disk. */
const readLocalFiles: LocalFileLoader = (dir) => LOCAL_FILE_NAMES.flatMap((name) => readLocalFile(dir, name) ?? []);

describe("readLocalFile", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "agents-local-unit-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("returns undefined when the directory has no local file", () => {
		for (const name of LOCAL_FILE_NAMES) assert.equal(readLocalFile(dir, name), undefined);
	});

	it("reads AGENTS.local.md and strips a BOM", () => {
		writeFileSync(join(dir, "AGENTS.local.md"), "\uFEFFpersonal rules\n");
		assert.deepEqual(readLocalFile(dir, "AGENTS.local.md"), { path: join(dir, "AGENTS.local.md"), content: "personal rules\n" });
		assert.equal(readLocalFile(dir, "CLAUDE.local.md"), undefined);
	});

	it("reads CLAUDE.local.md", () => {
		writeFileSync(join(dir, "CLAUDE.local.md"), "personal rules\n");
		assert.deepEqual(readLocalFile(dir, "CLAUDE.local.md"), { path: join(dir, "CLAUDE.local.md"), content: "personal rules\n" });
		assert.equal(readLocalFile(dir, "AGENTS.local.md"), undefined);
	});

	it("ignores a directory named like a local file", () => {
		for (const name of LOCAL_FILE_NAMES) {
			mkdirSync(join(dir, name));
			assert.equal(readLocalFile(dir, name), undefined);
		}
	});

	it("does not read AGENTS.md or CLAUDE.md themselves", () => {
		writeFileSync(join(dir, "AGENTS.md"), "team rules");
		writeFileSync(join(dir, "CLAUDE.md"), "team rules");
		for (const name of LOCAL_FILE_NAMES) assert.equal(readLocalFile(dir, name), undefined);
	});
});

describe("withLocalFiles", () => {
	const global: ContextFile = { path: join("home", ".pi", "agent", "AGENTS.md"), content: "global" };
	const root: ContextFile = { path: join("repo", "AGENTS.md"), content: "team" };
	const pkg: ContextFile = { path: join("repo", "pkg", "CLAUDE.md"), content: "pkg" };
	const rootLocal: ContextFile = { path: join("repo", "AGENTS.local.md"), content: "mine" };
	const pkgLocal: ContextFile = { path: join("repo", "pkg", "AGENTS.local.md"), content: "mine too" };
	const locals = new Map([
		["repo", [rootLocal]],
		[join("repo", "pkg"), [pkgLocal]],
	]);
	const load = (dir: string) => locals.get(dir) ?? [];

	it("inserts each local file right after the context file of its directory", () => {
		const input = [global, root, pkg];
		const { files, added } = withLocalFiles(input, load);
		assert.deepEqual(files, [global, root, rootLocal, pkg, pkgLocal]);
		assert.deepEqual(added, [
			{ sibling: root, local: rootLocal },
			{ sibling: pkg, local: pkgLocal },
		]);
		assert.deepEqual(input, [global, root, pkg], "input is not modified");
	});

	it("adds nothing when Pi loaded no context files", () => {
		assert.deepEqual(withLocalFiles([], load), { files: [], added: [] });
	});

	it("adds nothing for a directory whose context file Pi did not load", () => {
		const { files, added } = withLocalFiles([global, pkg], load);
		assert.deepEqual(files, [global, pkg, pkgLocal]);
		assert.equal(added.length, 1);
	});

	it("pairs with AGENTS.override.md", () => {
		const override: ContextFile = { path: join("repo", "AGENTS.override.md"), content: "override" };
		assert.deepEqual(withLocalFiles([override], load).files, [override, rootLocal]);
	});

	it("does not look next to files that are not Pi context files", () => {
		const other: ContextFile = { path: join("repo", "RULES.md"), content: "rules" };
		assert.deepEqual(withLocalFiles([other], load).files, [other]);
	});

	it("does not add a local file that is already present", () => {
		const input = [root, rootLocal];
		assert.deepEqual(withLocalFiles(input, load), { files: input, added: [] });
		const once = withLocalFiles([root, pkg], load).files;
		assert.deepEqual(withLocalFiles(once, load), { files: once, added: [] });
	});

	describe("with CLAUDE.local.md", () => {
		const rootClaudeLocal: ContextFile = { path: join("repo", "CLAUDE.local.md"), content: "mine, for Claude" };
		const loadBoth = (dir: string) => (dir === "repo" ? [rootLocal, rootClaudeLocal] : load(dir));

		it("adds it after the AGENTS.local.md of the same directory", () => {
			const { files, added } = withLocalFiles([global, root, pkg], loadBoth);
			assert.deepEqual(files, [global, root, rootLocal, rootClaudeLocal, pkg, pkgLocal]);
			assert.deepEqual(added, [
				{ sibling: root, local: rootLocal },
				{ sibling: root, local: rootClaudeLocal },
				{ sibling: pkg, local: pkgLocal },
			]);
		});

		it("adds it in a directory that has no AGENTS.local.md", () => {
			const { files } = withLocalFiles([root], () => [rootClaudeLocal]);
			assert.deepEqual(files, [root, rootClaudeLocal]);
		});

		it("does not add it again when it is already present", () => {
			const once = withLocalFiles([root, pkg], loadBoth).files;
			assert.deepEqual(withLocalFiles(once, loadBoth), { files: once, added: [] });
		});
	});

	describe("with a file whose content is already present", () => {
		const copyOf = (file: ContextFile, path: string): ContextFile => ({ path, content: file.content });

		it("does not add a CLAUDE.local.md with the content of the AGENTS.local.md next to it", () => {
			const copy = copyOf(rootLocal, join("repo", "CLAUDE.local.md"));
			const { files, added } = withLocalFiles([root], () => [rootLocal, copy]);
			assert.deepEqual(files, [root, rootLocal]);
			assert.deepEqual(added, [{ sibling: root, local: rootLocal }]);
		});

		it("does not add a local file with the content of a local file of another directory", () => {
			const copy = copyOf(rootLocal, join("repo", "pkg", "CLAUDE.local.md"));
			const { files } = withLocalFiles([root, pkg], (dir) => (dir === "repo" ? [rootLocal] : [copy]));
			assert.deepEqual(files, [root, rootLocal, pkg]);
		});

		it("does not add a local file with the content of a context file Pi loaded", () => {
			const copy = copyOf(pkg, join("repo", "AGENTS.local.md"));
			assert.deepEqual(withLocalFiles([root, pkg], (dir) => (dir === "repo" ? [copy] : [])).files, [root, pkg]);
		});
	});
});

describe("withLocalFiles with one file reached through two paths", () => {
	let root: string;
	let rules: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "agents-local-unit-"));
		rules = join(root, "rules");
		mkdirSync(rules);
		writeFileSync(join(rules, "AGENTS.md"), "team");
		writeFileSync(join(rules, "AGENTS.local.md"), "mine");
	});
	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	const contextFile = (dir: string): ContextFile => ({ path: join(dir, "AGENTS.md"), content: "team" });
	const localFile = (dir: string): ContextFile => ({ path: join(dir, "AGENTS.local.md"), content: "mine" });

	/** Create a file symlink, or skip the test where that is not permitted (Windows without extra privileges). */
	function symlinkFile(t: TestContext, target: string, path: string): boolean {
		try {
			symlinkSync(target, path, "file");
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
			t.skip("creating a file symlink is not permitted here");
			return false;
		}
	}

	it("adds a local file once when its directory is also reached through a link", () => {
		const agent = join(root, "agent");
		// A junction on Windows, where plain symlinks need extra privileges; a symlink elsewhere.
		symlinkSync(rules, agent, "junction");
		const { files, added } = withLocalFiles([contextFile(agent), contextFile(rules)], readLocalFiles);
		assert.deepEqual(files, [contextFile(agent), localFile(agent), contextFile(rules)]);
		assert.equal(added.length, 1);
	});

	it("adds a local file once when another directory has a symlink to it", (t) => {
		const agent = join(root, "agent");
		mkdirSync(agent);
		writeFileSync(join(agent, "AGENTS.md"), "global");
		if (!symlinkFile(t, join(rules, "AGENTS.local.md"), join(agent, "AGENTS.local.md"))) return;
		const global: ContextFile = { path: join(agent, "AGENTS.md"), content: "global" };
		const { files, added } = withLocalFiles([global, contextFile(rules)], readLocalFiles);
		assert.deepEqual(files, [global, localFile(agent), contextFile(rules)]);
		assert.equal(added.length, 1);
	});

	it("does not add a local file that is already present under its other path", () => {
		const agent = join(root, "agent");
		symlinkSync(rules, agent, "junction");
		const input = [contextFile(agent), localFile(rules)];
		assert.deepEqual(withLocalFiles(input, readLocalFiles), { files: input, added: [] });
	});

	it("knows a file under its other path by the path alone, whatever content was read from it", () => {
		const agent = join(root, "agent");
		symlinkSync(rules, agent, "junction");
		// The entry that is already present was read before the file was edited.
		const input = [contextFile(agent), { ...localFile(rules), content: "mine, before an edit" }];
		assert.deepEqual(withLocalFiles(input, readLocalFiles), { files: input, added: [] });
	});

	it("adds a CLAUDE.local.md that is a symlink to AGENTS.local.md only as AGENTS.local.md", (t) => {
		if (!symlinkFile(t, join(rules, "AGENTS.local.md"), join(rules, "CLAUDE.local.md"))) return;
		const { files, added } = withLocalFiles([contextFile(rules)], readLocalFiles);
		assert.deepEqual(files, [contextFile(rules), localFile(rules)]);
		assert.equal(added.length, 1);
	});

	it("adds a CLAUDE.local.md that is a hard link to AGENTS.local.md only as AGENTS.local.md", () => {
		linkSync(join(rules, "AGENTS.local.md"), join(rules, "CLAUDE.local.md"));
		const { files, added } = withLocalFiles([contextFile(rules)], readLocalFiles);
		assert.deepEqual(files, [contextFile(rules), localFile(rules)]);
		assert.equal(added.length, 1);
	});

	it("adds an AGENTS.local.md that is a symlink to CLAUDE.local.md under its own name", (t) => {
		rmSync(join(rules, "AGENTS.local.md"));
		writeFileSync(join(rules, "CLAUDE.local.md"), "mine");
		if (!symlinkFile(t, join(rules, "CLAUDE.local.md"), join(rules, "AGENTS.local.md"))) return;
		const { files, added } = withLocalFiles([contextFile(rules)], readLocalFiles);
		assert.deepEqual(files, [contextFile(rules), localFile(rules)]);
		assert.equal(added.length, 1);
	});
});

describe("patchFrozenPrompt", () => {
	const root: ContextFile = { path: "/repo/AGENTS.md", content: "team" };
	const pkg: ContextFile = { path: "/repo/pkg/AGENTS.md", content: "pkg" };
	const rootLocal: ContextFile = { path: "/repo/AGENTS.local.md", content: "mine" };
	const pkgLocal: ContextFile = { path: "/repo/pkg/AGENTS.local.md", content: "mine too" };
	const prompt = (...files: ContextFile[]) =>
		`preamble\n\n<project_context>\nProject-specific instructions and guidelines:\n\n${files.map(block).join("\n\n")}\n</project_context>\n\n<cwd>\n/repo\n</cwd>\n\n## Memory\nfrozen by another extension`;

	it("inserts each local block right after its sibling's block", () => {
		const patched = patchFrozenPrompt(prompt(root, pkg), [
			{ sibling: root, local: rootLocal },
			{ sibling: pkg, local: pkgLocal },
		]);
		assert.equal(patched, prompt(root, rootLocal, pkg, pkgLocal));
	});

	it("still finds the sibling when text was added in front of the prompt", () => {
		const patched = patchFrozenPrompt(`HEADER\n\n${prompt(root)}`, [{ sibling: root, local: rootLocal }]);
		assert.equal(patched, `HEADER\n\n${prompt(root, rootLocal)}`);
	});

	it("leaves the prompt alone when the sibling's block was removed from it", () => {
		const text = "preamble\n\n<cwd>\n/repo\n</cwd>";
		assert.equal(patchFrozenPrompt(text, [{ sibling: root, local: rootLocal }]), text);
	});

	it("does not insert a block twice", () => {
		const text = prompt(root, rootLocal);
		assert.equal(patchFrozenPrompt(text, [{ sibling: root, local: rootLocal }]), text);
	});

	describe("with several local files of one sibling", () => {
		const rootClaudeLocal: ContextFile = { path: "/repo/CLAUDE.local.md", content: "mine, for Claude" };
		const added = [
			{ sibling: root, local: rootLocal },
			{ sibling: root, local: rootClaudeLocal },
			{ sibling: pkg, local: pkgLocal },
		];

		it("inserts them after the sibling's block in their order", () => {
			assert.equal(patchFrozenPrompt(prompt(root, pkg), added), prompt(root, rootLocal, rootClaudeLocal, pkg, pkgLocal));
		});

		it("inserts the missing one after the one that is already there", () => {
			assert.equal(patchFrozenPrompt(prompt(root, rootLocal, pkg), added), prompt(root, rootLocal, rootClaudeLocal, pkg, pkgLocal));
		});
	});
});
