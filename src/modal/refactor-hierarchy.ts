import { App, ButtonComponent, Modal, Notice, TFile } from "obsidian";
import { DendronVault } from "../engine/vault";
import { DendronWorkspace } from "../engine/workspace";

interface RenameEntry {
  vault: DendronVault;
  file: TFile;
  oldBasename: string;
  newBasename: string;
}

const PREVIEW_LIMIT = 200;

/**
 * Refactor the note hierarchy with a regex find/replace on filenames.
 * The operation is rejected when it would result in duplicate or missing
 * filenames; affected notes are marked in the live preview.
 */
export class RefactorHierarchyModal extends Modal {
  private findText = "";
  private replaceText = "";
  private previewEl: HTMLElement;
  private statusEl: HTMLElement;
  private applyButton?: ButtonComponent;
  /** Per-file validation failure descriptions from the last computed plan */
  private entryErrors: Map<TFile, string> = new Map();

  constructor(app: App, private workspace: DendronWorkspace) {
    super(app);
  }

  onOpen(): void {
    this.contentEl.addClass("dendron-refactor-hierarchy");

    const header = this.contentEl.createDiv({ cls: "dendron-refactor-header" });
    header.createEl("div", { cls: "dendron-refactor-title", text: "Refactor Hierarchy" });

    const findInput = this.contentEl.createEl("input", {
      cls: "dendron-refactor-input",
      type: "text",
      placeholder: "Search",
    });
    findInput.addEventListener("input", () => {
      this.findText = findInput.value;
      this.refreshPreview();
    });

    const replaceInput = this.contentEl.createEl("input", {
      cls: "dendron-refactor-input",
      type: "text",
      placeholder: "Replace",
    });
    replaceInput.addEventListener("input", () => {
      this.replaceText = replaceInput.value;
      this.refreshPreview();
    });

    this.statusEl = this.contentEl.createEl("p", { cls: "dendron-refactor-status" });
    this.previewEl = this.contentEl.createEl("div", { cls: "dendron-refactor-preview" });

    const footer = this.contentEl.createDiv({ cls: "dendron-refactor-footer" });
    this.applyButton = new ButtonComponent(footer)
      .setCta()
      .setButtonText("Rename")
      .setDisabled(true)
      .onClick(() => this.apply());
    new ButtonComponent(footer).setButtonText("Cancel").onClick(() => this.close());
  }

  onClose() {
    this.contentEl.empty();
  }

  /**
   * Compute the rename plan and validate it: the operation fails when a
   * rename would leave a note with a missing (empty) name or when two notes
   * in the same vault would end up with the same filename.
   */
  private computePlan(): { entries: RenameEntry[]; invalidRegex?: string } {
    if (this.findText.length === 0) {
      this.entryErrors.clear();
      return { entries: [] };
    }

    let regex: RegExp;
    try {
      regex = new RegExp(this.findText);
    } catch (error) {
      this.entryErrors.clear();
      return { entries: [], invalidRegex: String(error.message ?? error) };
    }

    const entries: RenameEntry[] = [];
    const renames = new Map<TFile, string>();
    const finalNames = new Map<DendronVault, Map<string, number>>();
    for (const vault of this.workspace.vaultList) {
      const names = new Map<string, number>();
      finalNames.set(vault, names);
      for (const note of vault.tree.flatten()) {
        if (!(note.file instanceof TFile)) continue;
        const oldBasename = note.file.basename;
        const newBasename = oldBasename.replace(regex, this.replaceText);
        if (newBasename !== oldBasename) {
          const entry: RenameEntry = { vault, file: note.file, oldBasename, newBasename };
          entries.push(entry);
          renames.set(note.file, newBasename);
        }
        names.set(newBasename, (names.get(newBasename) ?? 0) + 1);
      }
    }

    // Per-file failure reasons
    this.entryErrors = new Map();
    const multipleVaults = this.workspace.vaultList.length > 1;
    for (const entry of entries) {
      const reasons: string[] = [];
      if (entry.newBasename.length === 0 || entry.newBasename.split(".").some((f) => f.length === 0))
        reasons.push("missing name");
      if ((finalNames.get(entry.vault)?.get(entry.newBasename) ?? 0) > 1)
        reasons.push("duplicate name");
      if (reasons.length > 0)
        this.entryErrors.set(entry.file, reasons.join(", "));
    }

    return { entries };
  }

  private refreshPreview() {
    const { entries, invalidRegex } = this.computePlan();

    if (invalidRegex) {
      this.setMessage(`Invalid regular expression: ${invalidRegex}`, [], false, false);
      return;
    }
    if (this.findText.length === 0) {
      this.setMessage("Enter a find expression to preview renames.", [], false, false);
      return;
    }
    if (entries.length === 0) {
      this.setMessage("No notes match the current expression.", [], false, false);
      return;
    }
    if (this.entryErrors.size > 0) {
      // Reasons are shown next to the affected notes in the preview
      this.setMessage("Validation errors found", entries, false, true);
      return;
    }

    this.setMessage(`${entries.length} note(s) will be renamed.`, entries, true, false);
  }

  /**
   * Show the affected notes as old -> new pairs, capped at PREVIEW_LIMIT rows.
   * Notes failing validation get their failure reason appended.
   */
  private renderEntries(entries: RenameEntry[]) {
    this.previewEl.empty();
    const multipleVaults = this.workspace.vaultList.length > 1;

    for (const entry of entries.slice(0, PREVIEW_LIMIT)) {
      const row = this.previewEl.createDiv({ cls: "dendron-refactor-row" });
      const oldEl = row.createEl("span", { cls: "dendron-refactor-old", text: entry.oldBasename });
      row.createEl("span", { cls: "dendron-refactor-arrow", text: " → " });
      const newEl = row.createEl("span", { cls: "dendron-refactor-new", text: entry.newBasename });
      if (multipleVaults) {
        row.title = `${entry.vault.config.name}: ${entry.oldBasename} → ${entry.newBasename}`;
        oldEl.classList.add("dendron-refactor-ambiguous");
        newEl.classList.add("dendron-refactor-ambiguous");
      }
      const failure = this.entryErrors.get(entry.file);
      if (failure) {
        row.createEl("span", { cls: "dendron-refactor-reason", text: ` (${failure})` });
        row.classList.add("dendron-refactor-row-error");
      }
    }
    if (entries.length > PREVIEW_LIMIT) {
      this.previewEl.createEl("div", {
        cls: "dendron-refactor-more",
        text: `…and ${entries.length - PREVIEW_LIMIT} more`,
      });
    }
  }

  /** Update status text and apply-button state, then show the preview rows */
  private setMessage(message: string, entries: RenameEntry[], canApply: boolean, isError: boolean) {
    this.statusEl.empty();
    this.statusEl.createEl("div", { text: message });
    this.statusEl.toggleClass("mod-error", isError);
    this.applyButton?.setDisabled(!canApply);
    this.renderEntries(entries);
  }

  /** Apply the validated rename plan. Per-file failures (e.g. races) are collected, not fatal. */
  private async apply() {
    const { entries } = this.computePlan();
    this.close();

    let renamed = 0;
    const failures: string[] = [];
    for (const entry of entries) {
      const folder = entry.vault.config.path === "/" ? "" : entry.vault.config.path.replace(/\/+$/, "");
      const newPath = `${folder ? folder + "/" : ""}${entry.newBasename}.md`;
      try {
        await this.app.fileManager.renameFile(entry.file, newPath);
        renamed++;
      } catch (error) {
        failures.push(`${entry.oldBasename} → ${entry.newBasename}: ${error?.message ?? error}`);
      }
    }

    if (failures.length > 0) {
      new Notice(`Refactor Hierarchy: renamed ${renamed} note(s), ${failures.length} failed.`);
      console.error("DendronTree: refactor hierarchy failures\n" + failures.join("\n"));
    } else {
      new Notice(`Refactor Hierarchy: renamed ${renamed} note(s).`);
    }
  }
}
