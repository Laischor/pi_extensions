import assert from "node:assert/strict";
import test from "node:test";
import { extractMarkdown, locateInSource } from "../extensions/copy-md.ts";

function copy(selection: string, source: string) {
	const match = locateInSource(selection, source);
	assert.ok(match, `expected a match for ${JSON.stringify(selection)}`);
	return extractMarkdown(source, selection, match);
}

const markdown = `Kurz: Das Verhalten ist so gebaut — ich hab im Pi-Code nachgesehen (\`getActiveSelectionText()\`): beim Selektieren
kopiert Pi **die gerenderten Bildschirmzeilen 1:1**.

## Was hilft

| Setting | Default |
|---|---|
| \`outputPad\` | \`1\` |

- **\`Ctrl+X\`** oder \`/copy\` → letzte Assistant-Antwort als Roh-Markdown
- \`outputPad: 0\` — der führende Whitespace kommt zum Teil vom Transcript-Padding

\`\`\`bash
cleanclip() { pbpaste | sed -E 's/^[[:space:]]+//' | pbcopy; }
\`\`\`
`;

test("soft-wrapped line inside a paragraph, rendered without inline code markers", () => {
	const out = copy("Das Verhalten ist so gebaut — ich hab im Pi-Code nachgesehen: beim Selektieren", markdown);
	assert.match(out, /`getActiveSelectionText\(\)`/);
	assert.equal(out.split("\n").length, 1);
});

test("selection that ends mid-bold gets the closing markers", () => {
	const out = copy("kopiert Pi die gerenderten Bildschirmzeilen 1:1.", markdown);
	assert.equal(out, "kopiert Pi **die gerenderten Bildschirmzeilen 1:1**");
});

test("selection that starts mid-bold gets the opening markers", () => {
	const out = copy("die gerenderten Bildschirmzeilen 1:1", markdown);
	assert.equal(out, "**die gerenderten Bildschirmzeilen 1:1**");
});

test("selection that starts inside a bold bullet keeps both markers", () => {
	const out = copy("  Ctrl+X oder /copy → letzte Assistant-Antwort als Roh-Markdown", markdown);
	assert.equal(out, "**`Ctrl+X`** oder `/copy` → letzte Assistant-Antwort als Roh-Markdown");
});

test("code block body keeps trailing punctuation", () => {
	const out = copy("  cleanclip() { pbpaste | sed -E 's/^[[:space:]]+//' | pbcopy; }", markdown);
	assert.equal(out, "cleanclip() { pbpaste | sed -E 's/^[[:space:]]+//' | pbcopy; }");
});

test("indentation and rendered bullets differ between render and source", () => {
	const source = `Intro.\n\n1. First **step** here\n2. Second \`step\` there\n`;
	const out = copy("    1. First step here\n    2. Second step there", source);
	assert.equal(out, "1. First **step** here\n2. Second `step` there");
});

test("rendered-only leading characters are tolerated", () => {
	const source = "This paragraph explains the behaviour of the copy command in detail.\n";
	const out = copy("│ This paragraph explains the behaviour of the copy command in detail.", source);
	assert.equal(out, "This paragraph explains the behaviour of the copy command in detail.");
});

test("triple emphasis is not broken", () => {
	const source = "Text ***bold italic*** Ende\n";
	const out = copy("Text bold italic Ende", source);
	assert.equal(out, "Text ***bold italic*** Ende");
});

test("link text stays a link", () => {
	const source = "Siehe [die Doku](https://pi.dev/docs) für Details.\n";
	const out = copy("Siehe die Doku (https://pi.dev/docs) für Details.", source);
	assert.match(out, /\[die Doku\]\(https:\/\/pi\.dev\/docs\)/);
});

test("no false positive on unrelated text", () => {
	assert.equal(locateInSource("completely unrelated words about nothing", markdown), undefined);
});

test("selection only in the user message", () => {
	const user = "wie kopiere ich denn den text aus pi am besten?";
	const out = copy(user, user);
	assert.equal(out, user);
});
