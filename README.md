# Pi Extensions

A [Pi](https://pi.dev) package with six extensions. They load automatically once the package is installed — no files to copy.

## Installation

```bash
pi install git:github.com/Laischor/pi_extensions
```

Then run `/reload` (or restart `pi`). Check with `pi list`.

To work on the extensions locally:

```bash
pi install ./pi_extensions
```

## Package Layout

```
pi_extensions/
├── package.json          # pi manifest (extensions/)
├── extensions/
│   ├── exit-command.ts
│   ├── clear-command.ts
│   ├── remember-last-model.ts
│   ├── model-specific-context.ts
│   ├── copy-md.ts
│   └── vim-select-keys.ts
├── tests/
│   └── copy-md.test.ts
├── README.md
└── LICENSE
```

## exit-command

Adds `/exit` as an alias for pi's built-in `/quit`. Other coding agents use `/exit`; pi only ships `/quit`. Both trigger the same clean shutdown.

---

## clear-command

Adds `/clear` as an alias for pi's built-in `/new`. Other coding agents use `/clear`; pi names the fresh-session command `/new`. Both start a new session the same way.

---

## remember-last-model

This extension remembers the last selected model across `/new` commands and fresh `pi` launches.

### Problem

Pi only persists `defaultProvider` and `defaultModel` when you press `Ctrl+S` in the `/model` command. A stale or missing default falls back to the first model in `models.json`.

### Solution

This extension:
- Persists the last selected model to `~/.pi/agent/last-model.json`
- Updates `~/.pi/agent/settings.json` (the sidecar) when possible
- Automatically restores the last model on:
  - `/new` command
  - Fresh `pi` startup (if no user messages exist)

### Toggle

Run `/remember-last-model` to open a menu item where you can enable or disable the extension. The state is stored in `~/.pi/agent/remember-last-model.json` (default: enabled). You can also toggle it directly: `/remember-last-model on` or `/remember-last-model off`. When disabled, the extension neither persists nor restores the model.

### Events

The extension hooks into:
- `model_select` - Saves model when selected via `set` or `cycle`
- `session_before_switch` - Saves current model before switching sessions
- `session_shutdown` - Saves current model on shutdown
- `session_start` - Restores last model on `new` or `startup`

---

## model-specific-context

This extension loads model-specific context files and injects them into the system prompt.

### Usage

Place Markdown files in `~/.pi/agent/models/`:
- `claude-sonnet-4.md` - Context for Claude Sonnet 4
- `gpt-4o.md` - Context for GPT-4o
- `anthropic.md` - Context for all Anthropic models (provider fallback)
- `generic.md` - Context for all models (global fallback)

### Resolution Order

1. `<model-id>.md` (e.g., `claude-sonnet-4-20250514.md`)
2. `<provider>.md` (e.g., `anthropic.md`)
3. `generic.md` (fallback for any model)

### Example

```markdown
# ~/.pi/agent/models/claude-sonnet-4.md

You are working with Claude Sonnet 4. Always:
- Use adaptive thinking for complex tasks
- Prefer concise code examples
- Ask clarifying questions before implementing large changes
```

### Events

The extension hooks into:
- `model_select` - Loads context file when model changes
- `before_agent_start` - Injects context into system prompt for each turn

---

## vim-select-keys

Adds vim/readline navigation to pi's selection dialogs: **Ctrl+N** moves to the next item and **Ctrl+P** to the previous one, in addition to the arrow keys.

This applies to every select list that uses the shared keybindings, including:
- the model selector (`/model`, Ctrl+L)
- the session picker (`/resume`)
- the session tree (`/tree`)
- `ctx.ui.select()` prompts from extensions
- tool/permission confirmations and other selection dialogs

### Why not just keybindings.json?

You can get the same result with `~/.pi/agent/keybindings.json`:

```json
{
  "tui.select.down": ["down", "ctrl+n"],
  "tui.select.up": ["up", "ctrl+p"]
}
```

This extension does it for you instead: it appends the keys to the shared `tui.select.*` keybinding definitions rather than to the user bindings, so they also survive `/reload` and apply to selectors that construct their own keybinding manager (like the session picker). An explicit `tui.select.*` entry in `keybindings.json` still takes precedence.

---

## copy-md

Copies the **Markdown source** of the part of a message you highlighted, instead of the rendered terminal text.

### Problem

Selecting text in pi's fullscreen transcript copies the rendered screen lines: Markdown syntax (`**bold**`, `` `code` ``, links, list markers) is gone, terminal indentation comes along, and soft-wrapped lines turn into hard newlines. `/copy` (Ctrl+X) solves that only for the *entire* last message.

### Solution

1. Select the text in the transcript as usual. With `fullscreenCopyOnSelect: true` (pi's default) the rendered selection lands in the clipboard.
2. Press **Ctrl+Shift+X** (or run `/copy-md`).
3. The clipboard now holds the Markdown source of exactly that span, with `**`/`` ` ``/links/list markers restored, balanced inline markers, and no terminal indentation.

A notification reports the matched length and a preview. If the selection cannot be found, the clipboard is left untouched.

### How it works

There is no API into the transcript selection, so the extension goes through the clipboard pi already filled:

1. Read the clipboard (the rendered selection).
2. Normalize selection and the session's message Markdown to letters/digits, then align: exact substring first, otherwise a greedy alignment anchored on the start of the selection (tolerates characters the renderer adds, such as bullets, line numbers, truncation markers).
3. Expand the matched range to whole words, trailing punctuation, and the surrounding `**`/`__`/`` ` ``/`~~` markers so the copied Markdown stays balanced.
4. Copy that source range.

Sources are the user and assistant messages of the current session, newest first. Tool output is not indexed, so selecting e.g. `bash` output reports "could not find that selection".

### Tests

```bash
node --test tests/
```
