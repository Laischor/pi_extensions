/**
 * Remember the last selected model across /new and fresh `pi` launches.
 *
 * Pi only persists defaultProvider/defaultModel on Ctrl+S in /model.
 * A stale or missing default falls back to the first model in models.json.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import { Container, type SettingItem, SettingsList } from "@earendil-works/pi-tui";

const agentDir = join(homedir(), ".pi", "agent");
const lastModelPath = join(agentDir, "last-model.json");
const settingsPath = join(agentDir, "settings.json");
const enabledPath = join(agentDir, "remember-last-model.json");

type LastModel = {
	provider: string;
	modelId: string;
};

type ExtensionState = {
	enabled?: boolean;
};

/** Default is enabled so existing installs keep their behavior. */
function isEnabled(): boolean {
	try {
		const parsed = JSON.parse(readFileSync(enabledPath, "utf8")) as ExtensionState;
		if (typeof parsed.enabled === "boolean") return parsed.enabled;
	} catch {
		// No state file yet, or unreadable: fall back to enabled.
	}
	return true;
}

function setEnabled(enabled: boolean): void {
	writeFileSync(enabledPath, `${JSON.stringify({ enabled }, null, 2)}\n`);
}

function readLastModel(): LastModel | undefined {
	try {
		const parsed = JSON.parse(readFileSync(lastModelPath, "utf8")) as Partial<LastModel>;
		if (typeof parsed.provider === "string" && typeof parsed.modelId === "string") {
			return { provider: parsed.provider, modelId: parsed.modelId };
		}
	} catch {
		// First run, or the sidecar is unreadable.
	}
	return undefined;
}

function persist(provider: string, modelId: string): void {
	writeFileSync(lastModelPath, `${JSON.stringify({ provider, modelId }, null, 2)}\n`);
	try {
		const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
		if (settings.defaultProvider === provider && settings.defaultModel === modelId) {
			return;
		}
		settings.defaultProvider = provider;
		settings.defaultModel = modelId;
		writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
	} catch {
		// Sidecar is enough for /new; settings.json is best-effort for the next launch.
	}
}

function persistCurrent(ctx: ExtensionContext): void {
	if (ctx.model) {
		persist(ctx.model.provider, ctx.model.id);
	}
}

function hasUserMessage(ctx: ExtensionContext): boolean {
	return ctx.sessionManager.getEntries().some(
		(entry) => entry.type === "message" && entry.message.role === "user",
	);
}

export default function (pi: ExtensionAPI) {
	let applying = false;

	pi.registerCommand("remember-last-model", {
		description: "Enable/disable remembering the last selected model",
		getArgumentCompletions: (prefix: string) => {
			const items = ["enabled", "disabled"]
				.filter((value) => value.startsWith(prefix))
				.map((value) => ({ value, label: value }));
			return items.length > 0 ? items : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();
			if (arg === "on" || arg === "enabled" || arg === "true" || arg === "off" || arg === "disabled" || arg === "false") {
				const enabled = arg === "on" || arg === "enabled" || arg === "true";
				setEnabled(enabled);
				ctx.ui.notify(`Remember last model: ${enabled ? "enabled" : "disabled"}`, "info");
				return;
			}

			if (ctx.mode !== "tui") {
				ctx.ui.notify(`Remember last model is ${isEnabled() ? "enabled" : "disabled"}`, "info");
				return;
			}

			await ctx.ui.custom((tui, theme, _kb, done) => {
				const items: SettingItem[] = [
					{
						id: "enabled",
						label: "Remember last model",
						currentValue: isEnabled() ? "enabled" : "disabled",
						values: ["enabled", "disabled"],
						description:
							"Persist the selected model across /new and fresh pi launches, and restore it on startup.",
					},
				];

				const container = new Container();
				container.addChild(
					new (class {
						render(_width: number) {
							return [theme.fg("accent", theme.bold("Remember Last Model")), ""];
						}
						invalidate() {}
					})(),
				);

				const settingsList = new SettingsList(
					items,
					Math.min(items.length + 2, 15),
					getSettingsListTheme(),
					(_id, newValue) => {
						setEnabled(newValue === "enabled");
					},
					() => {
						done(undefined);
					},
				);

				container.addChild(settingsList);

				return {
					capturesViewportInput: settingsList.capturesViewportInput,
					render(width: number) {
						return container.render(width);
					},
					invalidate() {
						container.invalidate();
					},
					handleInput(data: string) {
						settingsList.handleInput?.(data);
						tui.requestRender();
					},
				};
			});
		},
	});

	pi.on("model_select", async (event) => {
		if (applying) return;
		if (!isEnabled()) return;
		if (event.source !== "set" && event.source !== "cycle") return;
		persist(event.model.provider, event.model.id);
	});

	pi.on("session_before_switch", async (_event, ctx) => {
		if (!isEnabled()) return;
		persistCurrent(ctx);
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		if (!isEnabled()) return;
		persistCurrent(ctx);
	});

	pi.on("session_start", async (event, ctx) => {
		if (!isEnabled()) return;
		if (event.reason !== "new" && event.reason !== "startup") return;
		if (event.reason === "startup" && hasUserMessage(ctx)) return;

		const last = readLastModel();
		if (!last) return;
		if (ctx.model?.provider === last.provider && ctx.model?.id === last.modelId) return;

		const model = ctx.modelRegistry.find(last.provider, last.modelId);
		if (!model) return;

		applying = true;
		try {
			await pi.setModel(model);
		} finally {
			applying = false;
		}
	});
}
