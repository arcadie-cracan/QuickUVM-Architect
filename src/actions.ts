// The QuickUVM configuration actions (docs/03): setDut with explicitly
// confirmed heuristics, agent from a pin selection (with the perspective
// inversion!), agent from an interface (unfolding the modport), ignoring
// ports. All produce YAML edits through ConfigService.apply (WorkspaceEdit).

import * as path from "path";
import * as vscode from "vscode";
import { askInput, askPick } from "./ask";
import { withLineEnds } from "./textedit";
import {
  deriveConnections,
  directBlockChildren,
  parentComposition,
  planWireEdits,
  singleConnection,
  subenvMapping,
  subenvName,
  type ComposeResult,
} from "./compose";
import { ConfigService, TbEditTarget, docLineEnd, nameTakenMessage } from "./config";
// the name-based heuristics (including the _ni/_bi pitfall) live in heuristics (pure, tested)
import { kindBlockers, layoutBlockers } from "./benchid";
import {
  binProblem,
  coveredAgent,
  coverpointCandidates,
  coverpointWhy,
  crossBlockers,
  isRich,
  parseBinSpec,
  scoreboardEndpoints,
} from "./coverage";
import { CLOCK_RE, isSvName, resetIsActiveLow } from "./heuristics";
import { benchNets, busAgentCandidates, enumProblem, enumWhy, vipOnResetlessBlock } from "./refusals";
import { newNameProblem, sequenceMemberBlocker } from "./membernames";
import { sequencesOf } from "./sequences";
import { knobShown, knobSummary, MULTI_FIELDS, testValues } from "./inspector";
import { Instance, ModuleDef, Port, ProjectModel } from "./model";
import type { FileChange } from "./preview";
import { confirmGesture, PreviewProvider } from "./previewdiff";
import { proposeProbe } from "./probe";
import { connectedIface } from "./proposals";
import type { ProposalApply } from "./protocol";
import {
  compositionForbids,
  compositionGeneratedNames,
  regressRuns,
  vseqForbids,
  scoreboardNodeIds,
  type QuvmAgent,
  type QuvmConfig,
  type QuvmKnob,
} from "./quickuvm";
import type { QuvmPort } from "./quickuvm";
import {
  addressesOf,
  knobCascade,
  knobForm,
  knobNarrowed,
  knobProblemAt,
  knobProblems,
  knobsNeedWhy,
  knobMisfits,
  knobUses,
  knobValue,
  knobView,
  knobWhy,
  mergedWhy,
  newKnobProblem,
  parseKnobValues,
  withFields,
  type KnobField,
  type KnobForm,
  flatKnob,
  noKnobAt,
  mergedType,
} from "./knobs";
import { wholeWord } from "./handwritten";
import type { AssignField } from "./signals";
import { vipKey } from "./teststart";
import {
  configFileOf,
  dutGuess,
  isResetPin,
  planTemplate,
  templateOffers,
  TemplateError,
  type TemplateOptions,
} from "./templates";
import {
  inferenceIsReal,
  inferredComponents,
  keepOnFirstAnalysis,
  inferenceLost,
  type FirstAnalysisGesture,
  type KeepPlan,
  type LiveResolve,
  type ResolvedConfig,
} from "./resolved";

/** the plan of a first `analysis:` entry, with the reason it is not known */
type FirstKeep = KeepPlan & { why?: LiveResolve["why"] | "changed"; detail?: string };
import * as ops from "./yamlops";

/** `name = rest`, split at the first `=` */
function splitNamed(raw: string): [string, string] {
  const at = raw.indexOf("=");
  return at < 0 ? [raw.trim(), ""] : [raw.slice(0, at).trim(), raw.slice(at + 1)];
}

/** `NAME=value, NAME=value`; null = not that (a name no enum can have, no whole number) */
function parseEnumPairs(raw: string): Record<string, number> | null {
  const map: Record<string, number> = {};
  for (const pair of raw.split(",").filter((p) => p.trim())) {
    const [name, v] = splitNamed(pair);
    if (!isSvName(name) || !v.trim() || !Number.isInteger(Number(v))) {
      return null;
    }
    map[name] = Number(v);
  }
  return map;
}

const isAddress = (v: string): boolean => /^[A-Za-z_]\w*(\.[A-Za-z_]\w*)+$/.test(v);

/** the enumeration a port declares (a hand-written file may hold anything) */
function enumOf(port: QuvmPort | undefined): Record<string, unknown> {
  const e = (port as { enum?: unknown } | undefined)?.enum;
  return e && typeof e === "object" ? (e as Record<string, unknown>) : {};
}

/** a place in the code the user wrote in a generated file */
export interface Written {
  file: string;
  section: string;
  /** the file, absolute */
  path: string;
}

const refsNote = (n: number): string =>
  n === 1 ? vscode.l10n.t(" (1 reference updated)") : n ? vscode.l10n.t(" ({0} references updated)", n) : "";

export class Actions {
  constructor(
    private readonly getModel: () => ProjectModel | undefined,
    private readonly config: ConfigService,
    private readonly log: vscode.OutputChannel,
    private readonly preview: PreviewProvider,
    /** what quick-uvm resolves a configuration TEXT to (the live document, saved
     *  or not) — `ResolveService.resolveText`; absent = never known */
    private readonly resolveLive?: (text: string, uri: vscode.Uri) => Promise<LiveResolve>,
    /** where the user's code in the active bench's generated files has a word; null =
     *  not known (`GenStateService.writtenWhere`) */
    private readonly writtenWhere?: (word: string) => Promise<Written[] | null>
  ) {}

  private resolve(
    viewId: string | undefined
  ): { inst: Instance; def: ModuleDef } | undefined {
    const model = this.getModel();
    const inst = model?.instances.find((i) => i.path === viewId);
    const def = inst ? model?.modules[inst.module] : undefined;
    if (!inst || !def) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: open the symbol view of an instance first."
        )
      );
      return undefined;
    }
    return { inst, def };
  }

  // ------------------------------------------------------------- setDut

  /** Designating the DUT with heuristic proposals, never applied silently. */
  async setDut(viewId: string | undefined): Promise<void> {
    const r = this.resolve(viewId);
    if (!r) {
      return;
    }
    const { inst, def } = r;
    const oneBitIns = def.ports.filter((p) => p.dir === "in" && p.width === 1);
    // ONE heuristic for "Set as DUT", the subenv skeletons and the templates
    const guess = dutGuess(inst.module, def);
    let clock = guess.clock;
    // the reset CANDIDATE, offered even without a clock candidate (the user may
    // choose the clock by hand below); `dutGuess` itself gives a clockless DUT
    // no reset, and the spec below applies the same rule to what is confirmed
    const reset = guess.reset ?? def.ports.find(isResetPin)?.name ?? null;

    type Item = vscode.QuickPickItem & { id: string };
    const items: Item[] = [];
    if (clock) {
      items.push({
        id: "clock",
        label: vscode.l10n.t("$(watch) Clock: {0}", clock),
        detail: vscode.l10n.t("heuristic — uncheck if this is not the clock"),
        picked: true,
      });
    } else {
      items.push({
        id: "comb",
        label: vscode.l10n.t(
          "$(circuit-board) Combinational DUT (no clock of its own)"
        ),
        detail: vscode.l10n.t(
          "no clock candidate found; the testbench cadence remains"
        ),
        picked: true,
      });
    }
    if (reset) {
      const low = resetIsActiveLow(reset);
      // No "external" checkbox any more (Nov 2026): who drives the reset is
      // DERIVED by `ops.setDut` — the testbench top, unless an agent declares
      // the port. The unchecked box used to be the default and generated a
      // bench that does not elaborate (tb_top referenced a reset signal the
      // primary agent's interface does not have).
      items.push({
        id: "reset",
        label: vscode.l10n.t(
          "$(refresh) Reset: {0} (active on {1})",
          reset,
          low ? "0" : "1"
        ),
        detail: clock
          ? vscode.l10n.t(
              "driven by the testbench top (reset: {external: true}) — asserted for 5 clocks, then released"
            )
          : vscode.l10n.t(
              "applies only with a clock — QuickUVM leaves the reset of a combinational DUT unconnected"
            ),
        picked: true,
      });
    }
    const picked = await askPick(items, {
      canPickMany: true,
      title: vscode.l10n.t("Set as DUT: {0}", inst.module),
      placeHolder: vscode.l10n.t("What the extension found in the design — untick what is wrong"),
    });
    if (!picked) {
      return;
    }
    const has = (id: string) => picked.some((i) => i.id === id);

    if (clock && !has("clock")) {
      clock = null;
    }
    let combinational = !clock && (has("comb") || !items.some((i) => i.id === "comb"));
    if (!clock && !has("comb") && items.some((i) => i.id === "comb")) {
      // the user refuses combinational too: choose the clock manually
      const pick = await askPick(
        oneBitIns.map((p) => p.name),
        { title: vscode.l10n.t("Choose the clock port") }
      );
      if (!pick) {
        return;
      }
      clock = pick;
      combinational = false;
    }

    // a combinational DUT gets NO reset: quick-uvm refuses `combinational` +
    // `reset: {external: true}` and otherwise leaves the port unconnected, so
    // the pin stays an ordinary unmapped pin (visible in the port coverage) and
    // the user maps it to an agent or waives it — nothing is dropped silently
    const spec: ops.DutSpec = {
      module: inst.module,
      clock,
      reset: !combinational && has("reset") && reset ? reset : null,
      resetActiveLow: reset ? resetIsActiveLow(reset) : true,
      combinational,
    };
    // active config on a DIFFERENT dut: explicit choice — overwrite the dut of
    // the active config (phase 2 semantics) or create the config dedicated to
    // the block (the recursive composition flow, docs/03); nothing silent
    const activeDut = this.config.current.dut?.name;
    let uri: vscode.Uri | undefined;
    if (activeDut && activeDut !== inst.module && this.config.configUri) {
      const overwrite = vscode.l10n.t(
        "Change the DUT of the active config ({0} → {1})",
        activeDut,
        inst.module
      );
      const fresh = vscode.l10n.t(
        "Create {0}.quickuvm.yaml for this block (subenv child config)",
        inst.module
      );
      const pick = await askPick([fresh, overwrite], {
        title: vscode.l10n.t("Set as DUT: {0}", inst.module),
        placeHolder: vscode.l10n.t(
          'The active config targets "{0}" — choose what to do',
          activeDut
        ),
      });
      if (!pick) {
        return;
      }
      uri =
        pick === fresh
          ? await this.config.createConfigFor(inst.module)
          : await this.config.ensureConfig(inst.module);
    } else {
      uri = await this.config.ensureConfig(inst.module);
    }
    if (!uri) {
      return;
    }
    const created = this.config.justCreated;
    const applied = await this.config.apply((t) => ops.setDut(t, spec));
    // An intact shell is left as it is: `setDut` returns the same text, `apply`
    // writes nothing and answers false — and the clock and reset the user just
    // picked were dropped without a word (the message below sat inside the
    // `if (applied)`). A REFUSED mutation answers false too, so "nothing to
    // write" is asked of the mutation itself (validation, Dec 2026, B7.1).
    let unchanged = false;
    if (!applied) {
      try {
        const text = await this.config.readText();
        unchanged = ops.setDut(text, spec) === text;
      } catch {
        unchanged = false;
      }
    }
    if (applied || unchanged) {
      if (applied) {
        this.log.appendLine(`[actions] setDut ${inst.module} -> ${uri.fsPath}`);
      }
      if ((this.config.current.subenvs?.length ?? 0) >= 2) {
        // the clock and the reset just picked were NOT written: the top of a
        // composition stays the shell (`setDut`), and a gesture that drops an
        // answer says so
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "QuickUVM Architect: “{0}” is the top of a composition — it stays a combinational shell (no clock or reset of its own: the blocks carry theirs).",
            inst.module
          )
        );
      }
      if (created) {
        // The skeleton reached DISK the moment the file was created, but the `dut:`
        // only reached the buffer. Losing that buffer leaves a config that is not
        // partial but meaningless — and the extension then tells the user to
        // "Set as DUT first" when they already did (reported from a real run: the
        // file existed with project/clock/tests and nothing else). Persist the pair
        // together. Only on CREATION; editing an existing config keeps "the user
        // decides", and `quickuvm.autoSaveConfig` covers that if wanted.
        await (await vscode.workspace.openTextDocument(uri)).save();
      }
    }
  }

  // ------------------------------------------- templates (docs/08 R24)

  /**
   * "New Testbench…": a bench for the module of `viewId` from one of three
   * templates (src/templates.ts — pure, each a fold of the mutations above).
   * The plan is shown before anything exists: what it creates, what it LEFT
   * OUT, and the files as a diff on request. Never overwrites: an existing
   * `<module>.quickuvm.yaml` is opened instead.
   */
  async newTestbench(viewId: string | undefined): Promise<void> {
    const model = this.getModel();
    const r = this.resolve(viewId);
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!model || !r || !viewId || !root) {
      return;
    }
    const module = r.inst.module;
    const dir = this.config.configUri
      ? vscode.Uri.joinPath(this.config.configUri, "..")
      : root.uri;
    const topUri = vscode.Uri.joinPath(dir, configFileOf(module));
    const exists = async (uri: vscode.Uri): Promise<boolean> => {
      try {
        await vscode.workspace.fs.stat(uri);
        return true;
      } catch {
        return false;
      }
    };
    // the same file name anywhere in the folder is the same bench: a second
    // `<module>.quickuvm.yaml` in another folder would shadow or be shadowed
    const elsewhere = (await this.config.listConfigsBeside(topUri)).find(
      (u) => path.basename(u.fsPath) === configFileOf(module) && u.toString() !== topUri.toString()
    );
    if (elsewhere || (await exists(topUri))) {
      const there = elsewhere ?? topUri;
      const OPEN = vscode.l10n.t("Open it");
      const pick = await vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0} already exists — a template never overwrites a configuration.",
          vscode.workspace.asRelativePath(there)
        ),
        OPEN
      );
      if (pick === OPEN) {
        await vscode.commands.executeCommand("vscode.open", there);
      }
      return;
    }

    // the block configurations already next to it (composition reuses them)
    const existing = new Map<string, string>();
    const docs = new Map<string, vscode.TextDocument>();
    for (const rel of directBlockChildren(model, viewId)) {
      const child = model.instances.find((i) => i.path === `${viewId}.${rel}`);
      const file = child ? configFileOf(child.module) : undefined;
      if (!file || existing.has(file)) {
        continue;
      }
      try {
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(dir, file));
        existing.set(file, doc.getText());
        docs.set(file, doc);
      } catch {
        // not there: the plan creates it
      }
    }
    const opts: TemplateOptions = {
      seqItemStyle: vscode.workspace
        .getConfiguration("quickuvm")
        .get<"manual" | "field_macros">("seqItemStyle", "manual"),
      existing,
    };

    type Item = vscode.QuickPickItem & { id: string; available: boolean; why: string };
    const items: Item[] = templateOffers(model, viewId, opts).map((o) => ({
      id: o.id,
      available: o.available,
      why: o.detail,
      label: `${o.available ? "$(new-file)" : "$(circle-slash)"} ${o.title}`,
      description: o.available ? undefined : vscode.l10n.t("not for this module"),
      detail: o.detail,
    }));
    const picked = await askPick(items, {
      title: vscode.l10n.t("New testbench for {0}", module),
      placeHolder: vscode.l10n.t("Choose a starting point — nothing is written before you confirm"),
      matchOnDetail: true,
    });
    if (!picked) {
      return;
    }
    if (!picked.available) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: this template does not apply to {0} — {1}.", module, picked.why)
      );
      return;
    }
    let plan;
    try {
      plan = planTemplate(model, viewId, picked.id as Parameters<typeof planTemplate>[2], opts);
    } catch (e) {
      // a TemplateError is the template saying it does not apply; anything else
      // is a mutation refusing — both are the user's to read, neither is silent
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0}",
          e instanceof TemplateError || e instanceof Error ? e.message : String(e)
        )
      );
      return;
    }

    const changes: FileChange[] = [
      { label: plan.file, created: true, oldText: "", newText: plan.text },
      ...plan.children.map((c) => ({
        label: c.file,
        created: c.created,
        oldText: c.created ? "" : existing.get(c.file) ?? "",
        newText: c.text,
      })),
    ];
    const go = await confirmGesture(this.preview, {
      kind: "create",
      message: vscode.l10n.t(
        "Create {0} ({1} file(s)) from the template?",
        plan.file,
        changes.length
      ),
      detail: [
        ...plan.summary,
        ...(plan.notes.length ? ["", vscode.l10n.t("Left out:"), ...plan.notes.map((n) => `• ${n}`)] : []),
      ].join("\n"),
      verb: vscode.l10n.t("Create"),
      title: vscode.l10n.t("New testbench: {0}", module),
      changes,
    });
    if (!go) {
      return;
    }
    // what was shown is what is written: a file that appeared, or a block
    // config edited while the question waited, cancels
    const stale =
      (await exists(topUri)) ||
      plan.children.some((c) =>
        c.created ? false : docs.get(c.file)?.getText() !== existing.get(c.file)
      );
    if (stale) {
      this.warnStalePreview();
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(topUri, { contents: Buffer.from(plan.text, "utf8") });
    for (const c of plan.children) {
      const uri = vscode.Uri.joinPath(dir, c.file);
      const doc = docs.get(c.file);
      if (c.created) {
        // not `ignoreIfExists`: a file that appeared meanwhile fails the edit
        edit.createFile(uri, { contents: Buffer.from(c.text, "utf8") });
      } else if (doc) {
        edit.replace(
          uri,
          new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)),
          withLineEnds(doc.getText(), c.text, docLineEnd(doc))
        );
      }
    }
    if (!(await vscode.workspace.applyEdit(edit))) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: could not create the testbench files.")
      );
      return;
    }
    // an existing block config the plan edited (an agent set passive) is saved
    // WITH the files that were just created: quick-uvm reads the disk, and a
    // bench whose top is on disk while a child's edit sits in a dirty buffer
    // does not generate
    for (const c of plan.children) {
      if (!c.created) {
        await docs.get(c.file)?.save();
      }
    }
    await this.config.activate(topUri);
    await this.config.refresh(true); // a pinned one is the active one again
    this.log.appendLine(
      `[actions] newTestbench ${picked.id} ${module}: ${changes.map((c) => c.label).join(", ")}`
    );
    const notesTail = plan.notes.length
      ? vscode.l10n.t(" — {0} note(s) in the Output panel", plan.notes.length)
      : "";
    // `quickuvm.configFile` pins the active configuration: discovery goes back
    // to it, and saying "made active" would be false
    const isActive = this.config.configUri?.toString() === topUri.toString();
    void vscode.window.showInformationMessage(
      isActive
        ? vscode.l10n.t(
            "QuickUVM Architect: {0} created and made the active configuration{1}.",
            plan.file,
            notesTail
          )
        : vscode.l10n.t(
            "QuickUVM Architect: {0} created{1}. Another configuration is pinned as active (quickuvm.configFile) — use \"Choose Active Config\" to switch.",
            plan.file,
            notesTail
          )
    );
    for (const n of plan.notes) {
      this.log.appendLine(`[actions] newTestbench note: ${n}`);
    }
  }

  /**
   * docs/08 R24 — the Signals view's drop: `clock:` / `reset:` of several
   * agents in ONE edit ("" removes the key: back on the first domain), or, on a
   * composition, `block:` ("" = the top's clock). The legality is `dropPlan`'s
   * (pure); here only what the file says now is re-checked — a VIP reference
   * takes neither of the first two.
   */
  async assignDomain(
    names: string[],
    field: AssignField,
    value: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (field === "block") {
      await this.editAgentBlock(names, value, cfg);
      return;
    }
    if (!cfg.configUri || (field !== "clock" && field !== "reset")) {
      return;
    }
    const agentsNow = cfg.current.agents;
    const known = new Set(
      (Array.isArray(agentsNow) ? agentsNow : [])
        .filter((a) => a && typeof a === "object" && !a.from_vip)
        .map((a) => a.name)
    );
    const targets = [...new Set(names)].filter((n) => known.has(n));
    if (!targets.length) {
      return;
    }
    try {
      if (
        await cfg.apply((t) =>
          targets.reduce((acc, n) => ops.setAgentField(acc, n, field, value), t)
        )
      ) {
        this.log.appendLine(
          `[actions] assignDomain ${targets.join(",")} .${field} = ${value || "(first domain)"}`
        );
      }
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", e instanceof Error ? e.message : String(e))
      );
    }
  }

  /**
   * Puts a composition's own agents on the clock and reset of a composed block
   * (`block:`), or back on the top's (""), in ONE edit: the "Runs on" row, the
   * Signals view's drop and the quick-fix. The rules are the mutation's
   * (`agentBlockProblem`), which knows the blocks where they were read: of the
   * active configuration. What a VIP's interface takes is in its manifest, asked
   * here where the block has no reset to give it.
   */
  private async editAgentBlock(names: string[], block: string, cfg: TbEditTarget): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    const blocks = this.blocksOf(cfg);
    const agentsNow = cfg.current.agents;
    const agents = (Array.isArray(agentsNow) ? agentsNow : []).filter(
      (a): a is QuvmAgent & { name: string } => Boolean(a?.name) && names.includes(a.name as string)
    );
    for (const a of agents) {
      if (!block || a.block === block || !vipOnResetlessBlock(a, block, blocks)) {
        continue;
      }
      const from = String(a.from_vip);
      const manifest = path.isAbsolute(from)
        ? vscode.Uri.file(from)
        : vscode.Uri.joinPath(cfg.configUri, "..", from);
      const takes = (await this.vipInterface(manifest, a.name))?.reset;
      if (takes) {
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            "QuickUVM Architect: the VIP agent {0} takes a reset ({1}), and block {2} has none to give it: quick-uvm refuses the two together. Leave the agent on the top's clock and reset, or generate the VIP without a reset.",
            a.name,
            takes,
            block
          )
        );
        return;
      }
    }
    const targets = [...new Set(agents.map((a) => a.name))];
    if (
      targets.length &&
      (await cfg.apply((t) => targets.reduce((acc, n) => ops.setAgentBlock(acc, n, block, blocks), t)))
    ) {
      this.log.appendLine(`[actions] editAgentBlock ${targets.join(",")} = ${block || "(the top's clock)"}`);
    }
  }

  // ------------------------------------------------- agent from selection

  /**
   * Agent from the selected pins. The YAML directions are from the DUT's
   * perspective (docs/03): the DUT inputs become `inputs` (the agent drives them), the outputs
   * `outputs` with randomize: false.
   */
  async createAgentFromPins(
    viewId: string | undefined,
    pinIds: string[],
    preset?: string
  ): Promise<void> {
    const r = this.resolve(viewId);
    if (!r) {
      return;
    }
    const { inst, def } = r;
    if (!(await this.ensureDutForView(inst))) {
      return;
    }
    const names = pinIds
      .map((id) => id.replace(/^<port>\./, ""))
      .filter((n, i, all) => all.indexOf(n) === i);
    const ports = names
      .map((n) => def.ports.find((p) => p.name === n))
      .filter((p): p is Port => Boolean(p));
    if (ports.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: select the DUT pins for the agent first."
        )
      );
      return;
    }

    const specs = await this.agentPortSpecs(ports);
    if (!specs) {
      return;
    }
    const { inputs, outputs, inouts, skipped } = specs;

    if (inputs.length + outputs.length + inouts.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: no usable pin in the selection ({0}).",
          skipped.join("; ")
        )
      );
      return;
    }

    const name = await this.agentName(preset, suggestName(names));
    if (!name) {
      return;
    }
    const style = vscode.workspace
      .getConfiguration("quickuvm")
      .get<"manual" | "field_macros">("seqItemStyle", "manual");

    if (
      await this.config.apply((t) =>
        ops.createAgent(t, { name, inputs, outputs, inouts, seqItemStyle: style })
      )
    ) {
      // keep the main sentence stable; report inouts (and any exclusions) as an
      // optional parenthetical so the no-inout / no-exclusion case is unchanged
      const notes: string[] = [];
      if (inouts.length) {
        notes.push(vscode.l10n.t("{0} inouts", inouts.length));
      }
      if (skipped.length) {
        notes.push(vscode.l10n.t("excluded: {0}", skipped.join("; ")));
      }
      const note = notes.length ? ` (${notes.join("; ")})` : "";
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: agent \"{0}\" with {1} inputs / {2} outputs{3}.",
          name,
          inputs.length,
          outputs.length,
          note
        )
      );
    }
  }

  /**
   * The QuickUVM port specs of DUT pins (docs/03), shared by "Agent from
   * selection" and "Add pins to this agent" (docs/08 R10): clock/reset roles,
   * `ref` ports and unsized ports are skipped with a reason; an unpacked array
   * asks (flatten / exclude). null = the user cancelled a question.
   */
  private async agentPortSpecs(ports: Port[]): Promise<{
    inputs: ops.AgentPortSpec[];
    outputs: ops.AgentPortSpec[];
    inouts: ops.AgentPortSpec[];
    skipped: string[];
  } | null> {
    const roles = this.config.lastOverlay?.roles ?? {};
    const inputs: ops.AgentPortSpec[] = [];
    const outputs: ops.AgentPortSpec[] = [];
    const inouts: ops.AgentPortSpec[] = [];
    const skipped: string[] = [];

    for (const p of ports) {
      if (roles[p.name] === "clock" || roles[p.name] === "reset") {
        skipped.push(vscode.l10n.t("{0} (role {1})", p.name, roles[p.name]));
        continue;
      }
      // a waived pin is not swept into an agent by a selection around it: quick-uvm
      // refuses a port that is both
      if (roles[p.name] === "ignored") {
        skipped.push(vscode.l10n.t("{0} (waived — stop ignoring it first)", p.name));
        continue;
      }
      // SV `ref` ports have no QuickUVM equivalent (the schema's port kinds are
      // inputs/outputs/inouts) — still skipped. `inout`, by contrast, maps to
      // `ports.inouts[]` (schema §1.5) and is routed below, not dropped.
      if (p.dir === "ref") {
        skipped.push(
          vscode.l10n.t("{0} (ref port — not a QuickUVM port concept)", p.name)
        );
        continue;
      }
      if (p.width === null) {
        skipped.push(vscode.l10n.t("{0} (no fixed size)", p.name));
        continue;
      }
      let width = p.width;
      if (p.unpacked_dims) {
        // unpacked array: explicit decision per port (docs/03)
        const flat = vscode.l10n.t("Flatten (width={0})", p.width);
        const choice = await askPick(
          [flat, vscode.l10n.t("Exclude the port")],
          {
            title: vscode.l10n.t(
              "\"{0}\" is an unpacked array {1} × {2} bits — QuickUVM has no such notion",
              p.name,
              JSON.stringify(p.unpacked_dims),
              String(p.elem_width)
            ),
          }
        );
        if (!choice) {
          return null;
        }
        if (choice !== flat) {
          skipped.push(vscode.l10n.t("{0} (unpacked array excluded)", p.name));
          continue;
        }
        width = p.width;
      }
      const bucket =
        p.dir === "in" ? inputs : p.dir === "inout" ? inouts : outputs;
      bucket.push({ name: p.name, width });
    }
    return { inputs, outputs, inouts, skipped };
  }

  /**
   * docs/09 — "+" on the Ports of an agent: the DUT pins no agent has, that are not
   * the clock or the reset and are not waived. Several can be ticked at once.
   */
  async pickAgentPorts(viewId: string | undefined, agent: string): Promise<void> {
    const model = this.getModel();
    const dut = this.config.current.dut?.name;
    const inst =
      model?.instances.find((i) => i.path === viewId && i.module === dut) ??
      model?.instances.find((i) => i.module === dut);
    const def = inst ? model?.modules[inst.module] : undefined;
    if (!inst || !def) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: the ports are chosen from the pins of the DUT, and the design with {0} is not loaded.",
          dut ?? "dut.name"
        )
      );
      return;
    }
    const roles = this.config.lastOverlay?.roles ?? {};
    const claimed = new Set(
      (this.config.current.agents ?? []).flatMap((a) =>
        (["inputs", "outputs", "inouts"] as const).flatMap((s) => (a?.ports?.[s] ?? []).map((p) => p?.name))
      )
    );
    const free = def.ports.filter((p) => p.width !== null && !roles[p.name] && !claimed.has(p.name));
    if (!free.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: every pin of {0} already belongs to an agent, is the clock or the reset, or is waived.",
          inst.module
        )
      );
      return;
    }
    const picked = await askPick(
      free.map((p) => ({ label: p.name, description: `${p.dir} ${p.type}` })),
      { canPickMany: true, title: vscode.l10n.t("Ports of agent {0}: the DUT pins to add", agent) }
    );
    if (picked?.length) {
      await this.addPinsToAgent(inst.path, agent, picked.map((p) => p.label));
    }
  }

  /**
   * docs/08 R10 — a wire from a DUT pin dropped on a pin an agent already
   * claims: the dragged pins JOIN that agent (`addAgentPorts`), through the same
   * port derivation as "Agent from selection". Pins the agent already declares
   * are left alone (nothing to add = no edit).
   */
  async addPinsToAgent(
    viewId: string | undefined,
    agent: string,
    pinIds: string[]
  ): Promise<void> {
    const r = this.resolve(viewId);
    if (!r) {
      return;
    }
    const { inst, def } = r;
    if (!(await this.ensureDutForView(inst))) {
      return;
    }
    const decl = (this.config.current?.agents ?? []).find((a) => a.name === agent);
    if (!decl) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: agent \"{0}\" does not exist in the configuration.",
          agent
        )
      );
      return;
    }
    const names = pinIds
      .map((id) => id.replace(/^<port>\./, ""))
      .filter((n, i, all) => all.indexOf(n) === i);
    const ports = names
      .map((n) => def.ports.find((p) => p.name === n))
      .filter((p): p is Port => Boolean(p));
    if (ports.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: select the DUT pins for the agent first."
        )
      );
      return;
    }
    const have = new Set(
      [
        ...(decl.ports?.inputs ?? []),
        ...(decl.ports?.outputs ?? []),
        ...(decl.ports?.inouts ?? []),
      ].map((p) => p.name)
    );
    const fresh = ports.filter((p) => !have.has(p.name));
    if (fresh.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0} already belongs to agent \"{1}\".",
          names.join(", "),
          agent
        )
      );
      return;
    }
    // a port ANOTHER agent declares cannot be added here: checkConfig flags
    // port-claimed as an error and the generator refuses two drivers
    const claimedBy = new Map<string, string>();
    for (const a of this.config.current?.agents ?? []) {
      if (!a.name || a.name === agent) {
        continue;
      }
      for (const p of [
        ...(a.ports?.inputs ?? []),
        ...(a.ports?.outputs ?? []),
        ...(a.ports?.inouts ?? []),
      ]) {
        if (p.name) {
          claimedBy.set(p.name, a.name);
        }
      }
    }
    const free = fresh.filter((p) => !claimedBy.has(p.name));
    const takenNotes = fresh
      .filter((p) => claimedBy.has(p.name))
      .map((p) =>
        vscode.l10n.t("{0} (claimed by agent {1})", p.name, claimedBy.get(p.name) ?? "")
      );
    if (free.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: no usable pin in the selection ({0}).",
          takenNotes.join("; ")
        )
      );
      return;
    }
    const specs = await this.agentPortSpecs(free);
    if (!specs) {
      return;
    }
    const { inputs, outputs, inouts } = specs;
    const skipped = [...takenNotes, ...specs.skipped];
    const count = inputs.length + outputs.length + inouts.length;
    if (count === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: no usable pin in the selection ({0}).",
          skipped.join("; ")
        )
      );
      return;
    }
    if (
      await this.config.apply((t) =>
        ops.addAgentPorts(t, agent, { inputs, outputs, inouts })
      )
    ) {
      const note = skipped.length
        ? ` (${vscode.l10n.t("excluded: {0}", skipped.join("; "))})`
        : "";
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0} port(s) added to agent \"{1}\"{2}.",
          count,
          agent,
          note
        )
      );
    }
  }

  // ------------------------------------------------ agent from interface

  /** Agent from the interface port: unfolds the DUT's modport (docs/03). */
  async createAgentFromIface(
    viewId: string | undefined,
    portName: string,
    preset?: string
  ): Promise<void> {
    const model = this.getModel();
    const r = this.resolve(viewId);
    if (!r || !model) {
      return;
    }
    const { inst, def } = r;
    if (!(await this.ensureDutForView(inst))) {
      return;
    }
    const ifp = def.iface_ports.find((p) => p.name === portName);
    if (!ifp) {
      return;
    }

    // the connected interface instance: through the parent's view, otherwise by type
    const ifaceInst = connectedIface(model, inst, portName, ifp.interface);
    if (!ifaceInst?.iface) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: cannot find an instance of interface \"{0}\" with elaborated signals.",
          ifp.interface
        )
      );
      return;
    }
    const modportName = ifp.modport ?? "";
    const modport = ifaceInst.iface.modports[modportName];
    if (!modport) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: interface \"{0}\" has no modport \"{1}\" in the model.",
          ifp.interface,
          modportName
        )
      );
      return;
    }

    const widths = new Map(
      ifaceInst.iface.signals.map((s) => [s.name, s.width])
    );
    const inputs: ops.AgentPortSpec[] = [];
    const outputs: ops.AgentPortSpec[] = [];
    const skipped: string[] = [];
    for (const [signal, dir] of Object.entries(modport)) {
      const width = widths.get(signal) ?? null;
      if (CLOCK_RE.test(signal) && width === 1) {
        skipped.push(vscode.l10n.t("{0} (interface clock -> dut.clock)", signal));
        continue;
      }
      if (signal === "clk" || signal === "cb1") {
        skipped.push(vscode.l10n.t("{0} (the generated interface has that name already)", signal));
        continue;
      }
      if (width === null) {
        skipped.push(vscode.l10n.t("{0} (no fixed size)", signal));
        continue;
      }
      // the same perspective inversion: an `in` signal in the DUT's modport
      // => the DUT receives it => the agent drives it => inputs
      if (dir === "in") {
        inputs.push({ name: signal, width });
      } else if (dir === "out") {
        outputs.push({ name: signal, width });
      } else {
        skipped.push(vscode.l10n.t("{0} ({1} not supported)", signal, dir));
      }
    }
    if (inputs.length + outputs.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: modport \"{0}\" has no usable signals ({1}).",
          modportName,
          skipped.join("; ")
        )
      );
      return;
    }

    const name = await this.agentName(preset, portName);
    if (!name) {
      return;
    }
    const style = vscode.workspace
      .getConfiguration("quickuvm")
      .get<"manual" | "field_macros">("seqItemStyle", "manual");
    if (
      await this.config.apply((t) =>
        ops.createAgent(t, { name, inputs, outputs, seqItemStyle: style })
      )
    ) {
      const note = skipped.length
        ? vscode.l10n.t(" (excluded: {0})", skipped.join("; "))
        : "";
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: agent \"{0}\" from {1}.{2}{3}. The original SV interface remains the source of the specification; QuickUVM generates its own {0}_if.sv.",
          name,
          ifp.interface,
          modportName,
          note
        )
      );
    }
  }

  // ------------------------------------------------------ createSubenv

  /**
   * H1 subenvs from the blocks selected in the schematic view (docs/03): one
   * subenv per instance (the folds are unfolded into members), the child's config
   * `<modul>.quickuvm.yaml` next to the top config, created when needed with a skeleton +
   * heuristic dut; params with integer values only (the schema requires dict[str, int]).
   * The QuickUVM H1 constraints (children combinational only; params require
   * `parameters:` declared in the block's agent) are flagged in the confirmation.
   */
  async createSubenv(
    viewId: string | undefined,
    nodeIds: string[]
  ): Promise<void> {
    const model = this.getModel();
    const r = this.resolve(viewId);
    if (!r || !model) {
      return;
    }
    const { inst } = r;
    if (!(await this.ensureDutForView(inst))) {
      return;
    }
    const topUri = this.config.configUri;
    if (!topUri) {
      return;
    }
    // what QuickUVM refuses on a composition's top (coverage, a single-stream
    // scoreboard, a probe, …): said BEFORE the block list is shown and anything
    // is created — the mutation below is the wall, this is the same answer early
    const refusal = ops.compositionRefusal(await this.config.readText());
    if (refusal) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", refusal)
      );
      return;
    }
    // a VIP agent the bench consumes, whose interface takes a reset: the top of
    // a composition drives one at the level the VIP's manifest gives (since
    // quick-uvm 1.8.0, QuickUVM#145) — a manifest that does not say it is refused
    for (const a of this.config.current.agents ?? []) {
      if (!a?.name || typeof a.from_vip !== "string") {
        continue;
      }
      const mismatch = await this.vipResetMismatch(
        { ...this.config.current, subenvs: [{ name: "_", config: "_" }] },
        vscode.Uri.joinPath(topUri, "..", a.from_vip),
        a.name
      );
      if (mismatch) {
        void vscode.window.showErrorMessage(mismatch);
        return;
      }
    }

    // the selection -> child instances: the folds are unfolded, the interfaces are skipped
    const rels = [...new Set(nodeIds.flatMap(expandFold))];
    const targets: { rel: string; child: Instance }[] = [];
    for (const rel of rels) {
      const child = model.instances.find(
        (i) => i.path === `${inst.path}.${rel}`
      );
      if (child && !child.iface) {
        targets.push({ rel, child });
      }
    }
    if (targets.length === 0) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: select one or more child blocks in the schematic view first."
        )
      );
      return;
    }

    // proposals: unique names; the subenvs already present in YAML are skipped
    const existing = new Set(
      (this.config.current.subenvs ?? [])
        .map((s) => s.name)
        .filter((n): n is string => Boolean(n))
    );
    const used = new Set(existing);
    const already: string[] = [];
    interface Proposal {
      name: string;
      rel: string;
      module: string;
      configFile: string;
      params: Record<string, number>;
      skippedParams: string[];
    }
    const proposals: Proposal[] = [];
    for (const { rel, child } of targets) {
      const base = subenvName(rel);
      if (existing.has(base)) {
        already.push(rel);
        continue;
      }
      let name = base;
      for (let n = 2; used.has(name); n++) {
        name = `${base}_${n}`;
      }
      used.add(name);
      const params: Record<string, number> = {};
      const skippedParams: string[] = [];
      for (const [k, v] of Object.entries(child.params)) {
        if (/^-?\d+$/.test(v.trim())) {
          params[k] = Number(v.trim());
        } else {
          skippedParams.push(`${k}=${v}`);
        }
      }
      proposals.push({
        name,
        rel,
        module: child.module,
        configFile: `${child.module}.quickuvm.yaml`,
        params,
        skippedParams,
      });
    }
    if (proposals.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: the selected blocks are already subenvs ({0}).",
          already.join(", ")
        )
      );
      return;
    }

    // the missing child configs: skeleton + heuristic dut, summarized in the confirmation
    const dir = vscode.Uri.joinPath(topUri, "..");
    const newConfigs = new Map<string, { uri: vscode.Uri; spec: ops.DutSpec }>();
    // and the ones there that have probes, where quick-uvm refuses to compose those
    const probed = new Map<string, string[]>();
    const carried = new Map<string, string[]>(); // where it takes them along
    const there = new Map<string, QuvmConfig>(); // what the block configurations have
    for (const p of proposals) {
      if (newConfigs.has(p.module)) {
        continue;
      }
      const uri = vscode.Uri.joinPath(dir, p.configFile);
      try {
        await vscode.workspace.fs.stat(uri);
        const block = await this.configAt(uri);
        if (block) {
          there.set(p.module, block);
        }
        const probes = block ? ops.probeNames(block) : [];
        if (probes.length) {
          (ops.composesProbes() ? carried : probed).set(p.module, probes);
        }
      } catch {
        newConfigs.set(p.module, {
          uri,
          spec: dutGuess(p.module, this.getModel()?.modules[p.module]),
        });
      }
    }

    type Item = vscode.QuickPickItem & { proposal: Proposal };
    const items: Item[] = proposals.map((p) => {
      const fresh = newConfigs.get(p.module);
      const notes: string[] = [];
      if (Object.keys(p.params).length) {
        notes.push(
          `params: {${Object.entries(p.params)
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")}}`
        );
      }
      if (p.skippedParams.length) {
        notes.push(
          vscode.l10n.t("non-integer params omitted: {0}",
            p.skippedParams.join(", "))
        );
      }
      if (fresh) {
        // children with a clock are accepted by the H1 composition from the M1
        // clocked-subenv slice (single-clock, at most one reset) — the heuristic
        // skeleton always satisfies the condition
        notes.push(
          fresh.spec.combinational
            ? vscode.l10n.t("new config (combinational DUT)")
            : vscode.l10n.t(
                "new config (clock: {0}, reset: {1})",
                fresh.spec.clock ?? "?",
                fresh.spec.reset ?? "—"
              )
        );
      }
      if (Object.keys(p.params).length && carried.has(p.module)) {
        // quick-uvm warns of it when the simulation starts, not at generation
        notes.push(
          vscode.l10n.t("its probes keep the widths of its configuration: {0}", carried.get(p.module)!.join(", "))
        );
      }
      const probes = probed.get(p.module);
      if (probes) {
        notes.unshift(
          vscode.l10n.t("left out: it has probes ({0}), and quick-uvm refuses to compose it", probes.join(", "))
        );
      }
      return {
        proposal: p,
        label: p.name,
        description: `${p.module} → ${p.configFile}`,
        detail: notes.join(" • ") || undefined,
        picked: !probes,
      };
    });
    const picked = await askPick(items, {
      canPickMany: true,
      title: vscode.l10n.t("Create subenvs in {0}", inst.module),
      // nothing is written for what quick-uvm adds by itself, so nothing refuses the
      // gesture: that it goes is said here, and again after it
      placeHolder: inferenceLost(this.config.current, proposals.length)
        ? vscode.l10n.t(
            "A composition does not have the scoreboard and coverage quick-uvm adds by itself to this bench"
          )
        : vscode.l10n.t(
            "Confirm the subenvs to add; params require the block agent to declare `parameters:`"
          ),
    });
    if (!picked || picked.length === 0) {
      return;
    }

    // 1. the missing child configs, only for the confirmed modules
    const chosenModules = new Set(picked.map((i) => i.proposal.module));
    // ticked by hand although the list said why not: said again, before a block
    // configuration or a subenv is written
    for (const m of chosenModules) {
      const probes = probed.get(m);
      if (probes) {
        this.refuseProbedBlock(`${m}.quickuvm.yaml`, probes);
        return;
      }
    }
    const creations = [...newConfigs.entries()].filter(([m]) =>
      chosenModules.has(m)
    );
    const scaffolds = creations.map(([module, c]) => ({
      uri: c.uri,
      text: ops.setDut(ops.newConfigText(module), c.spec),
    }));
    const specs: ops.SubenvSpec[] = picked.map((i) => ({
      name: i.proposal.name,
      config: i.proposal.configFile,
      params: i.proposal.params,
    }));

    // docs/08 R19: a new block config is a file the user has not seen — with
    // more than one file in play the gesture is previewed / confirmed per
    // `previewEdits` (a top-only composition stays immediate: the QuickPick
    // already confirmed it)
    const topOld = await this.config.readText();
    let topNew: string;
    for (const [i, [module]] of creations.entries()) {
      there.set(module, ops.blockConfig(scaffolds[i].text));
    }
    const blocks = {
      ...this.config.childConfigs,
      ...Object.fromEntries(picked.map((i) => [i.proposal.name, there.get(i.proposal.module)])),
    };
    try {
      topNew = ops.createSubenvs(topOld, specs, { blocks });
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", String(e instanceof Error ? e.message : e))
      );
      return;
    }
    const changes: FileChange[] = scaffolds.map((s) => ({
      label: path.basename(s.uri.fsPath),
      created: true,
      oldText: "",
      newText: s.text,
    }));
    changes.push({ label: path.basename(topUri.fsPath), oldText: topOld, newText: topNew });
    const go = await confirmGesture(this.preview, {
      kind: "multi-file",
      message: vscode.l10n.t(
        "Create {0} subenv(s) in {1}, with {2} new block config(s)?",
        specs.length,
        path.basename(topUri.fsPath),
        creations.length
      ),
      verb: vscode.l10n.t("Create"),
      title: vscode.l10n.t("Create subenvs in {0}", inst.module),
      changes,
    });
    if (!go) {
      return;
    }
    if ((await this.config.readText()) !== topOld) {
      this.warnStalePreview(); // the top was edited while the question waited
      return;
    }

    if (creations.length) {
      const edit = new vscode.WorkspaceEdit();
      for (const s of scaffolds) {
        edit.createFile(s.uri, {
          ignoreIfExists: true,
          contents: Buffer.from(s.text, "utf8"),
        });
      }
      await vscode.workspace.applyEdit(edit);
      for (const [, c] of creations) {
        this.log.appendLine(`[actions] createSubenv: created ${c.uri.fsPath}`);
      }
    }

    // A bench that keeps its own agents AND composes subenvs is VALID in
    // QuickUVM 1.0 (assumption A9 lifted): the own agents become boundary agents
    // (H2), wired at the subsystem boundary — `createSubenvs` preserves them.
    // The top itself becomes a combinational shell, with agents or without
    // (quick-uvm refuses a clocked top on a composition), and what a
    // composition's top cannot have was refused above.

    const lost = inferenceLost(this.config.current, specs.length);
    // 2. the subenvs entries into the top config (a single WorkspaceEdit)
    if (await this.config.apply((t) => ops.createSubenvs(t, specs, { blocks }))) {
      const notes: string[] = [];
      // (the shell comes with the second block: one block changes nothing yet)
      if (
        ops.parseQuvm(topOld).dut?.combinational !== true &&
        this.config.current.dut?.combinational === true
      ) {
        notes.push(
          vscode.l10n.t(
            "the top is now a combinational shell — a composition instantiates the blocks' DUTs, not its own"
          )
        );
      }
      if (lost) {
        notes.push(
          vscode.l10n.t(
            "the scoreboard and coverage quick-uvm added by itself to this bench are gone — a composition gets none by itself; its top can have a scoreboard with two streams (Add scoreboard)"
          )
        );
      }
      if (creations.length) {
        notes.push(
          vscode.l10n.t(
            "{0} new block config(s) — configure their agents next",
            creations.length
          )
        );
      }
      if (already.length) {
        notes.push(
          vscode.l10n.t("already subenvs: {0}", already.join(", "))
        );
      }
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0} subenv(s) added{1}.",
          specs.length,
          notes.length ? ` (${notes.join("; ")})` : ""
        )
      );
    }
  }

  // ------------------------------------ the verification view (3b, slice 2)

  /** the names of the agents from the active config */
  /** every library sequence of the configuration (D28): each is a class and a
   *  file of its own, so a test or a virtual sequence cannot take its name */
  private librarySequenceNames(cfg: TbEditTarget): Set<string> {
    const agents: unknown = cfg.current.agents;
    return new Set((Array.isArray(agents) ? agents : []).flatMap((a) => Actions.libraryOf(a)));
  }

  /** the names of an agent's library sequences — defensive: `sequences:` is not
   *  one of the shapes the parser reports, and the file may be half typed
   *  (`sequences: 5`, a bare `-`) */
  private static libraryOf(agent: unknown): string[] {
    return sequencesOf(agent)
      .map((s) => s.name)
      .filter((n): n is string => typeof n === "string" && n !== "");
  }

  private agentNames(cfg: TbEditTarget, activeOnly = false): string[] {
    return (cfg.current.agents ?? [])
      .filter((a) => !activeOnly || a.active !== false)
      .map((a) => a.name)
      .filter((n): n is string => Boolean(n));
  }

  /** The clock-domain names of a bench: the `name` of each entry when `clock:` is
   *  a list (multi-domain, schema §1.4), else the single domain (`dut.clock` or the
   *  default `clk`). Used to offer a probe's sampling domain only when there is a
   *  real choice (>1 domain). */
  private static clockDomainNames(cfg: QuvmConfig): string[] {
    const clock = (cfg as { clock?: unknown }).clock;
    if (Array.isArray(clock)) {
      const names = clock.map((d) => {
        const n = d && typeof d === "object"
          ? (d as { name?: unknown }).name
          : undefined;
        return typeof n === "string" && n ? n : "clk";
      });
      return names.length ? names : ["clk"];
    }
    return [cfg.dut?.clock ?? "clk"];
  }

  /** a unique name for a new entry (`base`, then `base2`, `base3`…) */
  /** is `v` in `names`, letter case apart? A test, a sequence or a virtual
   *  sequence is a FILE named after it, and quick-uvm 1.6.0 refuses two names
   *  that are one file on Windows and macOS (QuickUVM#129) */
  private static hasFileName(names: ReadonlySet<string | undefined>, v: string): boolean {
    const low = v.toLowerCase();
    for (const n of names) {
      if (typeof n === "string" && n.toLowerCase() === low) {
        return true;
      }
    }
    return false;
  }

  private static uniqueName(base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
      return base;
    }
    for (let n = 2; ; n++) {
      const name = `${base}${n}`;
      if (!taken.has(name)) {
        return name;
      }
    }
  }

  /** Coverage collector for an agent (`analysis.coverage`, docs/03).
   *  `cfg` = the active config (panel) OR the open document (CustomTextEditor). */
  /**
   * docs/07 "Interim" — what the FIRST `analysis:` entry must carry over from
   * inference, or `null` when the bench already declares `analysis:` (nothing
   * is inferred there, so there is nothing to keep). `analysis:` with no value
   * is implicit, as it is for the scene and for `materializeAnalysis`.
   */
  private async firstAnalysisKeep(
    cfg: TbEditTarget,
    gesture: FirstAnalysisGesture
  ): Promise<FirstKeep | null> {
    const a: unknown = cfg.current.analysis;
    if ((a !== undefined && a !== null) || !cfg.configUri) {
      return null;
    }
    // a composition, a VIP, a replicated agent: quick-uvm infers nothing there
    // (`inferenceIsReal`) — nothing to keep, nothing to ask: the plain gesture.
    // Judged on the LIVE text: asked of `resolve`, an unsaved composition's
    // block paths do not resolve from the temporary copy, and the answer was a
    // refusal put to the user as a modal
    if (!inferenceIsReal(cfg.current)) {
      return null;
    }
    const uri = cfg.configUri;
    const text = await cfg.readText();
    // asked of the generator about the text AS IT STANDS — the cached resolve
    // describes the file on disk, which lags while the document is unsaved.
    // About a second of Python: said in the status bar, not left to look hung
    const resolveLive = this.resolveLive;
    const live: LiveResolve = resolveLive
      ? await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Window,
            title: vscode.l10n.t("QuickUVM Architect: asking quick-uvm what this bench infers…"),
          },
          () => resolveLive(text, uri)
        )
      : { resolved: null, why: "failed" };
    const plan = keepOnFirstAnalysis(live.resolved, this.agentNames(cfg), gesture);
    if (plan.known) {
      return plan;
    }
    // an answer that is not about this bench: the document changed meanwhile
    return live.resolved
      ? { ...plan, why: "changed" }
      : { ...plan, why: live.why, detail: live.detail };
  }

  /**
   * A first `analysis:` entry whose inferred set is NOT known (a quick-uvm
   * without `resolve`, a configuration it refuses, a composition edited but
   * not saved): writing it may take components away, and nothing can say
   * which. Asked, never assumed — `true` = go on.
   */
  private async confirmUnknownInference(keep: FirstKeep | null): Promise<boolean> {
    if (!keep || keep.known) {
      return true;
    }
    const GO = vscode.l10n.t("Add anyway");
    // the remedy depends on WHY it is not known — one text for all three sent a
    // user with an old quick-uvm to "save and try again", which never helps
    const why =
      keep.why === "no-command"
        ? vscode.l10n.t(
            "This quick-uvm has no `resolve` command (1.1.0 or newer has it), so the extension cannot tell what would be lost."
          )
        : keep.why === "refused"
          ? vscode.l10n.t(
              "quick-uvm refuses the configuration as it stands ({0}). Fix that and try again to have the inferred components kept.",
              keep.detail ?? "?"
            )
          : keep.why === "changed"
            ? vscode.l10n.t(
                "The configuration changed while quick-uvm was reading it. Try again to have the inferred components kept."
              )
            : vscode.l10n.t(
                "quick-uvm could not be asked ({0}). Try again to have the inferred components kept.",
                keep.detail ?? "?"
              );
    const pick = await vscode.window.showWarningMessage(
      vscode.l10n.t(
        "QuickUVM Architect: this bench has no `analysis:` block, so quick-uvm infers components for it — and what it infers could not be read."
      ),
      {
        modal: true,
        detail:
          why +
          " " +
          vscode.l10n.t(
            "By default it is a scoreboard and a coverage collector on the first agent. Adding this entry declares `analysis:`, and whatever was inferred is no longer generated."
          ),
      },
      GO
    );
    return pick === GO;
  }

  private componentNames(ids: string[]): string {
    return ids
      .map((id) =>
        id.startsWith("cov:")
          ? vscode.l10n.t("coverage on {0}", id.slice(4))
          : vscode.l10n.t("scoreboard {0}", id.slice(3))
      )
      .join(", ");
  }

  /** the inferred components a first `analysis:` entry writes along with itself */
  private keptNames(keep: KeepPlan | null): string {
    return keep?.known
      ? this.componentNames([
          ...keep.scoreboards.map((s) => `sb:${s.name}`),
          ...keep.coverage.map((c) => `cov:${c}`),
        ])
      : "";
  }

  /** says what the first `analysis:` entry kept, replaced or could not keep —
   *  a mode switch is never silent. The user adds ONE thing and another box stops
   *  being a ghost: the message says which, why, and the way back */
  private reportKept(keep: KeepPlan | null, added: string, addedScoreboard: boolean): void {
    if (!keep || !keep.known) {
      return; // declared already, or asked beforehand (`confirmUnknownInference`)
    }
    const kept = this.keptNames(keep);
    const parts: string[] = [];
    if (kept) {
      parts.push(
        vscode.l10n.t(
          "Also written to the configuration: {0}. Until now quick-uvm added this on its own; from the first entry under `analysis:` on, it generates only what is listed there. Delete what you do not want.",
          kept
        )
      );
    }
    if (keep.replaced.length) {
      parts.push(
        vscode.l10n.t(
          "The inferred {0} is replaced by {1} (the same source agent).",
          this.componentNames(keep.replaced.map((n) => `sb:${n}`)),
          added
        )
      );
    }
    if (keep.dangling.length) {
      parts.push(
        vscode.l10n.t(
          "Not kept, their agent is no longer in the configuration: {0}.",
          this.componentNames(keep.dangling)
        )
      );
    }
    if (keep.scoreboards.length && addedScoreboard) {
      // the generator's own rule, easy to lose code to: with ONE scoreboard the
      // files are `<dut>_scoreboard.svh` / `<dut>_reference_model.svh`, with
      // two each gets its name in them — the kept scoreboard is regenerated
      // under new file names, and a prediction written in the old file stays there
      parts.push(
        vscode.l10n.t(
          "With two scoreboards quick-uvm names the generated files after each — code you wrote in the single scoreboard's files stays in the old files."
        )
      );
    }
    if (parts.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", parts.join(" "))
      );
    }
  }

  async addCoverage(preselect?: string, cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    const agents = this.agentNames(cfg);
    if (!agents.length) {
      return this.warnNoAgents();
    }
    // entries come in both forms (bare name / rich model) — docs/07 P3b
    const covered = new Set(
      (cfg.current.analysis?.coverage ?? []).map((c) => coveredAgent(c))
    );
    const choices = agents.filter((a) => !covered.has(a));
    if (preselect && covered.has(preselect)) {
      // the gesture named THIS agent: substituting another one silently (the
      // single remaining candidate) would cover the wrong agent (review finding)
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: agent \"{0}\" already has a coverage collector.",
          preselect
        )
      );
      return;
    }
    if (!choices.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: every agent already has a coverage collector.")
      );
      return;
    }
    let agent = preselect && choices.includes(preselect) ? preselect : undefined;
    if (!agent) {
      // one candidate = no choice; ask only when there is something to decide
      if (choices.length === 1) {
        agent = choices[0];
      } else {
        agent = await askPick(choices, {
          title: vscode.l10n.t("Coverage collector — which agent's transactions?"),
          placeHolder: vscode.l10n.t("pick an agent (its <agent>_cov is wired to the env)"),
        });
        if (!agent) {
          return;
        }
      }
    }
    const a = agent;
    // the first `analysis:` entry leaves implicit mode: what quick-uvm inferred
    // is declared with it, in ONE edit (one undo step)
    const keep = await this.firstAnalysisKeep(cfg, { kind: "coverage", agent: a });
    if (!(await this.confirmUnknownInference(keep))) {
      return;
    }
    if (
      await cfg.apply((t) =>
        keep?.known ? ops.addCoverageKeeping(t, a, keep) : ops.addCoverage(t, a)
      )
    ) {
      this.log.appendLine(`[actions] addCoverage ${a}`);
      this.reportKept(keep, vscode.l10n.t("coverage on {0}", a), false);
    }
  }

  /** Scoreboard from the agents' streams (`analysis.scoreboards`, docs/03). */
  async addScoreboard(preselSource?: string, cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    // docs/07 P3c — on a composition the endpoints also include the children's agents
    // (`<subenv>.<agent>`), which is what makes a scoreboard cross-block. `childAgents`
    // is only tracked on the active config; a per-file editor target keeps its own.
    const agents = scoreboardEndpoints(
      this.agentNames(cfg),
      cfg === this.config ? this.config.childAgents : {}
    );
    if (!agents.length) {
      return this.warnNoAgents();
    }
    // Each agent labelled with what it IS, so the choice can be made without knowing
    // the schema vocabulary. The old prompt said "stimulus/source agent" over a bare
    // name list, which read as a free-text field: a user typed the scoreboard's name
    // into it, matched nothing, and the gesture aborted silently.
    const item = (a: string): vscode.QuickPickItem => {
      const decl = (cfg.current.agents ?? []).find((x) => x.name === a);
      return {
        label: a,
        description: !decl
          ? vscode.l10n.t("agent of a composed block")
          : decl.active === false
            ? vscode.l10n.t("passive agent — monitors only")
            : vscode.l10n.t("active agent — drives + monitors"),
      };
    };

    let source =
      preselSource && agents.includes(preselSource) ? preselSource : undefined;
    if (!source) {
      if (agents.length === 1) {
        // no choice to make — asking is pure friction (same shortcut as
        // addVirtualSequence takes for a single active agent)
        source = agents[0];
      } else {
        const pick = await askPick(agents.map(item), {
          title: vscode.l10n.t("Scoreboard — whose transactions are predicted FROM?"),
          placeHolder: vscode.l10n.t(
            "pick the agent whose stream feeds the predictor (the scoreboard's name is asked at the end)"
          ),
        });
        if (!pick) {
          return;
        }
        source = pick.label;
      }
    }
    const src = source;
    const others = agents.filter((a) => a !== src);
    const NONE = vscode.l10n.t("None — single-stream");
    // On a composition a scoreboard compares two streams, in order (docs/03):
    // what the mutation would refuse is not asked — no "None", no strategy.
    const twoStreamOnly = compositionForbids(cfg.current, "single-stream");
    if (twoStreamOnly && others.length === 0) {
      // The blocks' agents (`<subenv>.<agent>`) are known only for the ACTIVE
      // configuration: a per-file editor on another file sees the top's own
      // agents alone, and "no second agent" was false there whenever the
      // blocks have agents (review).
      void vscode.window.showErrorMessage(
        cfg === this.config
          ? vscode.l10n.t(
              "QuickUVM Architect: a composition's scoreboard compares two streams, and no second agent was found — the top has one of its own, and no block's configuration with an agent could be read."
            )
          : vscode.l10n.t(
              "QuickUVM Architect: a composition's scoreboard compares two streams, and this editor sees one agent. The agents of the blocks (<subenv>.<agent>) are offered from the diagram panel, when this file is the active configuration."
            )
      );
      return;
    }
    let monitor: string | undefined;
    if (others.length) {
      const monPick = await askPick(
        [
          ...(twoStreamOnly
            ? []
            : [
                {
                  label: NONE,
                  description: vscode.l10n.t(
                    "check {0}'s own outputs against the prediction",
                    src
                  ),
                },
              ]),
          ...others.map(item),
        ],
        {
          title: vscode.l10n.t("Scoreboard — compare the prediction from “{0}” AGAINST?", src),
          placeHolder: twoStreamOnly
            ? vscode.l10n.t(
                "the agent whose observed stream is compared (a composition's scoreboard has two streams)"
              )
            : vscode.l10n.t("a second agent whose observed stream is compared, or None"),
        }
      );
      if (monPick === undefined) {
        return;
      }
      monitor = monPick.label === NONE ? undefined : monPick.label;
    }
    // else: the only agent is the source, so single-stream is the ONLY possibility —
    // a pick listing just "None" asks a question with one answer. The comparison
    // strategy below is likewise skipped, being two-stream only.

    let match: "in_order" | "out_of_order" = "in_order";
    let matchKey: string | undefined;
    if (monitor && !twoStreamOnly) {
      const IN = vscode.l10n.t("In order (FIFO pair)");
      const OOO = vscode.l10n.t("Out of order (keyed pool — a reordering DUT)");
      const mPick = await askPick([IN, OOO], {
        title: vscode.l10n.t("Scoreboard: comparison strategy"),
      });
      if (!mPick) {
        return;
      }
      if (mPick === OOO) {
        match = "out_of_order";
        matchKey = await askInput({
          title: vscode.l10n.t("Match key (monitor transaction field)"),
          prompt: vscode.l10n.t("the field each response is keyed on (required for out-of-order)"),
          validateInput: (v) =>
            isSvName(v)
              ? undefined
              : vscode.l10n.t("not a SystemVerilog identifier, or a reserved word"),
        });
        if (!matchKey) {
          return;
        }
      }
    }

    // the first `analysis:` entry leaves implicit mode: the inferred scoreboard
    // on ANOTHER source and the inferred coverage are declared with this one
    // (docs/07 "Interim"), so their names are taken; an inferred scoreboard on
    // THIS source is replaced, and its name — `sbd`, the default below — is free
    const keep = await this.firstAnalysisKeep(cfg, { kind: "scoreboard", source: src });
    if (!(await this.confirmUnknownInference(keep))) {
      return;
    }
    const taken = new Set(
      [...(cfg.current.analysis?.scoreboards ?? []), ...(keep?.scoreboards ?? [])]
        .map((s) => s.name)
        .filter((n): n is string => Boolean(n))
    );
    const kept = this.keptNames(keep);
    const name = await askInput({
      title: vscode.l10n.t("Scoreboard name"),
      prompt: kept
        ? // said BEFORE it happens: another box is about to stop being a ghost
          vscode.l10n.t(
            "Will also be written to the configuration: {0} — quick-uvm adds this on its own only while nothing is listed under `analysis:`",
            kept
          )
        : vscode.l10n.t(
            "the generated class is <dut>_scoreboard; this names the entry in analysis.scoreboards"
          ),
      value: Actions.uniqueName("sbd", taken),
      validateInput: (v) =>
        !isSvName(v)
          ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
          : taken.has(v)
            ? vscode.l10n.t("a scoreboard with this name already exists")
            : this.nameTaken(cfg, (c) => ({
                ...c,
                // what the gesture will write: the monitor decides which functions of
                // whose item are called, the kept scoreboards how the classes are named
                analysis: {
                  ...c.analysis,
                  scoreboards: [
                    ...(c.analysis?.scoreboards ?? []),
                    { name: v, source: src, ...(monitor ? { monitor } : {}) },
                    ...((keep?.known ? keep.scoreboards : []) as { name: string; source: string; monitor?: string; match?: "in_order" }[]),
                  ],
                  ...(keep?.known && keep.coverage.length
                    ? { coverage: [...(c.analysis?.coverage ?? []), ...keep.coverage] }
                    : {}),
                },
              })),
    });
    if (!name) {
      return;
    }
    const spec = { name, source: src, monitor, match, matchKey };
    if (
      await cfg.apply((t) =>
        keep?.known ? ops.addScoreboardKeeping(t, spec, keep) : ops.addScoreboard(t, spec)
      )
    ) {
      this.log.appendLine(
        `[actions] addScoreboard ${name} (${src}${monitor ? ` vs ${monitor}` : ""})`
      );
      this.reportKept(keep, vscode.l10n.t("scoreboard {0}", name), true);
    }
  }

  /** Virtual sequence coordinating the sequencers of the active agents (C2, docs/03). */
  async addVirtualSequence(cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    const active = this.agentNames(cfg, true);
    if (!active.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: a virtual sequence needs at least one active agent.")
      );
      return;
    }
    const forbidden = vseqForbids(cfg.current);
    if (forbidden) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", `a virtual sequence — ${forbidden}`)
      );
      return;
    }
    const taken = new Set(
      (cfg.current.virtual_sequences ?? [])
        .map((v) => v.name)
        .filter((n): n is string => Boolean(n))
    );
    const librarySequences = this.librarySequenceNames(cfg);
    // on a composition (quick-uvm >= 1.4.0 generates its virtual sequences) the
    // name may be no other generated file's — the blocks' included, which only
    // the active configuration's service has read (review of #91: the default
    // `vseq` collided with a block's own)
    const generated =
      (cfg.current.subenvs?.length ?? 0) > 0
        ? compositionGeneratedNames(
            cfg.current,
            this.blocksOf(cfg)
          )
        : new Set<string>();
    const name = await askInput({
      title: vscode.l10n.t("Virtual sequence name"),
      value: Actions.uniqueName("vseq", new Set([...taken, ...generated])),
      validateInput: (v) =>
        !isSvName(v)
          ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
          : Actions.hasFileName(taken, v)
            ? vscode.l10n.t("a virtual sequence with this name already exists")
            : Actions.hasFileName(librarySequences, v)
              ? vscode.l10n.t(
                  "a sequence has this name — a virtual sequence and a sequence are both classes"
                )
              : Actions.hasFileName(generated, v)
                ? vscode.l10n.t(
                    "another generated file of this composition has this name — a composition is one folder and one name space"
                  )
                : (sequenceMemberBlocker(v, true) ?? undefined),
    });
    if (!name) {
      return;
    }
    const picked =
      active.length === 1
        ? active
        : await askPick(
            active.map((a) => ({ label: a, picked: true })),
            {
              canPickMany: true,
              title: vscode.l10n.t("Virtual sequence: agents to coordinate"),
            }
          ).then((sel) => sel?.map((i) => i.label));
    if (!picked || picked.length === 0) {
      return;
    }
    const SEQ = vscode.l10n.t("Sequential");
    const PAR = vscode.l10n.t("Parallel (fork…join)");
    const modePick =
      picked.length === 1
        ? SEQ
        : await askPick([SEQ, PAR], {
            title: vscode.l10n.t("Virtual sequence: run mode"),
          });
    if (!modePick) {
      return;
    }
    // each agent runs its default sequence, or one of its library (D28) — asked
    // only for an agent that has a library
    const steps: { agent: string; sequence: string }[] = [];
    for (const a of picked) {
      const library = Actions.libraryOf((cfg.current.agents ?? []).find((x) => x?.name === a));
      let sequence = `${a}_seq`;
      if (library.length) {
        const choice = await askPick(
          [
            { label: sequence, description: vscode.l10n.t("the agent's default sequence") },
            ...library.map((s) => ({ label: s })),
          ],
          { title: vscode.l10n.t("Virtual sequence {0}: the sequence agent {1} runs", name, a) }
        );
        if (!choice) {
          return;
        }
        sequence = choice.label;
      }
      steps.push({ agent: a, sequence });
    }
    const spec: ops.VseqSpec = {
      name,
      mode: modePick === PAR ? "parallel" : "sequential",
      steps,
    };
    if (await cfg.apply((t) => ops.addVirtualSequence(t, spec))) {
      this.log.appendLine(`[actions] addVirtualSequence ${name} (${picked.join(", ")})`);
    }
  }

  /**
   * docs/08 R19 — the confirmation of a DESTRUCTIVE single-file gesture, with
   * the diff preview: the mutation runs on the target's current text first (what
   * the preview shows is what will be written), then `confirmGesture` asks per
   * `quickuvm.previewEdits`. The caller still applies through `cfg.apply`.
   */
  private async confirmMutation(
    cfg: TbEditTarget,
    mutate: (t: string) => string,
    ask: { message: string; detail?: string; verb: string; title: string }
  ): Promise<boolean> {
    const uri = cfg.configUri;
    if (!uri) {
      return false;
    }
    const oldText = await cfg.readText();
    let newText: string;
    try {
      newText = ops.runMutation(this.blocksOf(cfg), oldText, mutate);
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", String(e instanceof Error ? e.message : e))
      );
      return false;
    }
    const go = await confirmGesture(this.preview, {
      ...ask,
      kind: "destructive",
      changes: [{ label: path.basename(uri.fsPath), oldText, newText }],
    });
    if (!go) {
      return false;
    }
    // the apply re-runs the mutation on the then-current text: a document edited
    // while the question waited would get an edit the preview never showed
    if ((await cfg.readText()) !== oldText) {
      this.warnStalePreview();
      return false;
    }
    return true;
  }

  private warnStalePreview(): void {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        "QuickUVM Architect: the configuration changed while the preview was open — run the gesture again."
      )
    );
  }

  /**
   * Deletes a component of the verification environment (slice 2), with a MODAL
   * confirmation. Scoreboard/coverage/vseq are leaves (no one references them). For
   * an AGENT, the confirmation summarizes the cascade (its coverage, the scoreboards with
   * source/monitor == agent, the vseq steps) — the `removeAgent` mutation executes it.
   */
  async deleteComponent(
    kind: string,
    name: string,
    cfg: TbEditTarget = this.config,
    /** the diagram node id — a scoreboard is addressed by ORDINAL (`sb:x#2`) */
    id?: string
  ): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    if (!name) {
      return;
    }
    if (kind === "test") {
      return this.removeTest(name, cfg); // its own question: the last test is special
    }
    let label: string;
    let detail: string | undefined;
    let mutate: (t: string) => string;
    switch (kind) {
      case "scoreboard": {
        const index = id ? scoreboardNodeIds(cfg.current).findIndex((n) => n?.id === id) : -1;
        label = vscode.l10n.t('scoreboard "{0}"', name);
        mutate = (t) => ops.removeScoreboard(t, name, index >= 0 ? index : undefined);
        break;
      }
      case "coverage":
        label = vscode.l10n.t('the coverage collector for "{0}"', name);
        mutate = (t) => ops.removeCoverage(t, name);
        break;
      case "vseq":
        label = vscode.l10n.t('virtual sequence "{0}"', name);
        mutate = (t) => ops.removeVirtualSequence(t, name);
        break;
      case "probe":
        label = vscode.l10n.t('probe "{0}"', name);
        mutate = (t) => ops.removeProbe(t, name);
        break;
      case "agent": {
        label = vscode.l10n.t('agent "{0}"', name);
        const cascade = this.agentCascade(name, cfg);
        if (cascade.length) {
          detail = vscode.l10n.t("This also removes: {0}.", cascade.join(", "));
        }
        const composedChild = await this.isComposedChild(cfg.configUri);
        if (composedChild && (cfg.current.agents ?? []).some((a) => a?.name === name && a.knobs?.length)) {
          const there = vscode.l10n.t("Another bench composes this configuration. The values its tests give to the configuration fields of the agent are in its own file and stay there, and quick-uvm will refuse them.");
          detail = [detail, there].filter(Boolean).join("\n");
        }
        mutate = (t) => ops.removeAgent(t, name, { composedChild });
        break;
      }
      default:
        return;
    }
    // docs/08 R19: the modal gains "Preview changes" — the cascade as a diff
    const go = await this.confirmMutation(cfg, mutate, {
      message: vscode.l10n.t("Delete {0}?", label),
      detail,
      verb: vscode.l10n.t("Delete"),
      title: vscode.l10n.t("Delete {0}", label),
    });
    if (!go) {
      return;
    }
    if (await cfg.apply(mutate)) {
      this.log.appendLine(`[actions] deleteComponent ${kind} ${name}`);
    }
  }

  /** The summary of what falls when an agent is deleted, for the modal confirmation. */
  private agentCascade(name: string, target: TbEditTarget): string[] {
    const cfg = target.current;
    const out: string[] = [];
    const gone = new Set<string>(); // the virtual sequences that go whole
    if ((cfg.analysis?.coverage ?? []).some((c) => coveredAgent(c) === name)) {
      out.push(vscode.l10n.t("its coverage collector"));
    }
    for (const s of cfg.analysis?.scoreboards ?? []) {
      if (s.source === name || s.monitor === name) {
        out.push(vscode.l10n.t('scoreboard "{0}"', s.name ?? "?"));
      }
    }
    for (const v of cfg.virtual_sequences ?? []) {
      const body = v.body ?? [];
      if (!body.some((st) => st.agent === name)) {
        continue;
      }
      // the sequence disappears only if ALL steps belong to the agent
      const whole = body.every((st) => st.agent === name);
      out.push(
        whole
          ? vscode.l10n.t('virtual sequence "{0}"', v.name ?? "?")
          : vscode.l10n.t('a step in "{0}"', v.name ?? "?")
      );
      if (whole) {
        gone.add(v.name ?? "");
      }
    }
    // the tests that ran a sequence of the agent, or a virtual sequence that
    // goes with it: they run the default stimulus again
    const tests = (cfg.tests ?? [])
      .filter((t) => t?.sequence?.agent === name || (t?.vseq !== undefined && gone.has(t.vseq)))
      .map((t) => t.name ?? "?");
    if (tests.length) {
      out.push(vscode.l10n.t("what the tests {0} were set to run", tests.join(", ")));
    }
    // the values the tests and the regression's runs give to its configuration fields
    const values = knobCascade(cfg, addressesOf(cfg, name));
    const users = [...values.tests, ...values.runs];
    if (users.length) {
      out.push(vscode.l10n.t("the values of its configuration fields in {0}", users.map((n) => `"${n}"`).join(", ")));
    }
    for (const run of values.removedRuns) {
      out.push(vscode.l10n.t('run "{0}" of the regression, which sets only its configuration fields', run));
    }
    return out;
  }

  // ------------------------------ bench-level configuration (docs/07 line 3, P2)

  /**
   * Clock-domain authoring (docs/07 P4). `add` needs a domain name (prompted, since
   * a fresh domain has no port to name it after); the rest carry theirs. A list is a
   * different generation mode from a mapping, so the add/collapse conversions are
   * deliberate, and a removal blocked by an agent using the domain is reported.
   */
  async editClock(
    op: string,
    args: { name?: string; field?: string; value?: string },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    try {
      let done = false;
      switch (op) {
        case "add": {
          const taken = new Set(
            (Array.isArray(cfg.current.clock) ? cfg.current.clock : [])
              .map((d) => (d as { name?: string }).name)
              .filter(Boolean)
          );
          taken.add(cfg.current.dut?.clock || "clk");
          // asked BEFORE the name: the Signals view's "+" and the command reach
          // this on a composition too (the panel's button is disabled there)
          const noList =
            Array.isArray(cfg.current.clock) && cfg.current.clock.length
              ? null
              : compositionForbids(cfg.current, "clock-list");
          if (noList) {
            void vscode.window.showErrorMessage(vscode.l10n.t("QuickUVM Architect: {0}", `a clock domain — ${noList}`));
            return;
          }
          const name = await askInput({
            title: vscode.l10n.t("New clock domain"),
            value: "sck",
            validateInput: (v) =>
              !isSvName(v)
                ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
                : taken.has(v)
                  ? vscode.l10n.t("a clock domain with this name already exists")
                  : undefined,
          });
          if (!name) {
            return;
          }
          done = await cfg.apply((t) => ops.addClockDomain(t, name));
          break;
        }
        case "remove":
          done = await cfg.apply((t) => ops.removeClockDomain(t, args.name ?? ""));
          break;
        case "collapse":
          done = await cfg.apply((t) => ops.collapseClocks(t));
          break;
        case "port":
          done = await cfg.apply((t) => ops.setDutClock(t, args.value ?? ""));
          break;
        case "set": {
          const f = args.field as ops.ClockField;
          let value: string | number | undefined = args.value ?? "";
          if (value === "") {
            value = undefined;
          } else if (f === "period" || f === "drive_offset_pct") {
            const n = Number(value);
            // quick-uvm: period >= 1; drive_offset_pct is a percentage, 0..99
            const ok = f === "period" ? n >= 1 : n >= 0 && n <= 99;
            if (!Number.isInteger(n) || !ok) {
              return;
            }
            value = n;
          }
          // (a combinational block another bench composes generates no clock)
          const composedChild =
            f === "period" || f === "unit" ? await this.isComposedChild(cfg.configUri) : false;
          done = await cfg.apply((t) =>
            ops.setClockDomainField(t, args.name ?? "", f, value, { composedChild })
          );
          break;
        }
        default:
          return;
      }
      if (done) {
        this.log.appendLine(`[actions] editClock ${op} ${args.name ?? ""}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Consume an agent BY REFERENCE from a separately generated VIP (docs/07 P5, F2').
   * The user picks a `.qvip` manifest; we read the agents it ships and add a
   * `{name, from_vip}` entry with the path RELATIVE to the consuming config, which is
   * how QuickUVM resolves it. The agent's own source is never regenerated — the VIP's
   * package filelist is chained instead.
   */
  async addVipAgent(cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    const picked = await vscode.window.showOpenDialog({
      title: vscode.l10n.t("Consume a VIP agent"),
      openLabel: vscode.l10n.t("Use VIP"),
      canSelectMany: false,
      filters: { "QuickUVM VIP manifest": ["qvip"] },
    });
    const manifest = picked?.[0];
    if (!manifest) {
      return;
    }
    let agents: string[] = [];
    let manifestText = "";
    try {
      const doc = await vscode.workspace.openTextDocument(manifest);
      manifestText = doc.getText();
      const parsed = ops.parseQuvm(manifestText) as unknown as {
        agents?: Record<string, unknown>;
      };
      agents = Object.keys(parsed.agents ?? {});
    } catch {
      agents = [];
    }
    if (!agents.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0} ships no agents — generate the VIP first (kind: vip).",
          path.basename(manifest.fsPath)
        )
      );
      return;
    }
    const taken = new Set(this.agentNames(cfg));
    const free = agents.filter((a) => !taken.has(a));
    if (!free.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: this bench already has an agent named {0}.",
          agents.join(", ")
        )
      );
      return;
    }
    const name =
      free.length === 1
        ? free[0]
        : await askPick(free, {
            title: vscode.l10n.t("VIP agent to consume"),
          });
    if (!name) {
      return;
    }
    // relative to the CONSUMING config — QuickUVM resolves `from_vip` from there
    const rel = path
      .relative(path.dirname(cfg.configUri.fsPath), manifest.fsPath)
      .split(path.sep)
      .join("/");
    const mismatch = await this.vipResetMismatch(cfg.current, manifest, name);
    if (mismatch) {
      void vscode.window.showErrorMessage(mismatch);
      return;
    }
    const own = ops.vipAgentConfig(manifestText, name);
    const blocks = { ...this.blocksOf(cfg), ...(own ? { [vipKey(name)]: { agents: [own] } } : {}) };
    if (await cfg.apply((t) => ops.addVipAgent(t, name, rel, { blocks }))) {
      this.log.appendLine(`[actions] addVipAgent ${name} from ${rel}`);
    }
  }

  /** the interface of a VIP's agent and the reset it takes, from the manifest and,
   *  where that does not say, the header of the generated interface; null = the
   *  manifest cannot be read */
  private async vipInterface(
    manifest: vscode.Uri,
    agent: string
  ): Promise<{ manifestText: string; iface: string | null; reset: ReturnType<typeof ops.vipAgentReset> } | null> {
    let manifestText: string;
    try {
      manifestText = Buffer.from(await vscode.workspace.fs.readFile(manifest)).toString("utf8");
    } catch {
      return null;
    }
    const iface = ops.vipAgentInterface(manifestText, agent);
    let ifaceText: string | null = null;
    if (iface) {
      try {
        const file = vscode.Uri.joinPath(manifest, "..", `${iface}.sv`);
        ifaceText = Buffer.from(await vscode.workspace.fs.readFile(file)).toString("utf8");
      } catch {
        ifaceText = null;
      }
    }
    return { manifestText, iface, reset: ops.vipAgentReset(manifestText, agent, ifaceText) };
  }

  /**
   * Why the VIP agent `agent` of `manifest` cannot sit on this bench, or null
   * (`vipResetConflict`, both ways). What its interface takes is the manifest's
   * `reset:`, or — a manifest names no port for an interface without one, and one
   * written before 1.4.0 names none at all — the header of its `<interface>.sv`.
   * quick-uvm refuses each of these itself since 1.5.0 (QuickUVM#147), at
   * `generate`; here the agent is refused before it is written, with what to
   * change.
   */
  private async vipResetMismatch(
    config: QuvmConfig,
    manifest: vscode.Uri,
    agent: string
  ): Promise<string | null> {
    const vip = await this.vipInterface(manifest, agent);
    if (!vip) {
      return null; // unreadable: QuickUVM will say so itself
    }
    const { manifestText, iface, reset } = vip;
    const conflict = ops.vipResetConflict(
      config,
      reset,
      ops.vipAgentConfig(manifestText, agent),
      ops.vipAgentResetActiveLow(manifestText, agent)
    );
    if (conflict === null) {
      return null;
    }
    if (conflict.kind === "name-differs") {
      return vscode.l10n.t(
        "QuickUVM Architect: the VIP agent {0} takes the reset {1}, and this bench connects {2} to it — tb_top would name a port {3} does not have, and quick-uvm refuses the bench. Name this bench's reset {1}, or generate the VIP with `dut.reset: {2}`.",
        agent,
        reset ?? "",
        conflict.bench ?? "",
        iface ?? agent
      );
    }
    if (conflict.kind === "level-differs") {
      const [high, low] = [vscode.l10n.t("active high"), vscode.l10n.t("active low")];
      return vscode.l10n.t(
        "QuickUVM Architect: the VIP agent {0} waits for the reset {1} as {2} (its manifest), and this bench drives it as {3} — the agent's driver and monitor would wait for a release that never comes, or drive through the reset. Give this bench's reset the VIP's level (`active_low: {4}`), or generate the VIP with this one's.",
        agent,
        conflict.bench ?? "",
        conflict.benchActiveLow ? high : low,
        conflict.benchActiveLow ? low : high,
        String(!conflict.benchActiveLow)
      );
    }
    if (conflict.kind === "takes-none") {
      return vscode.l10n.t(
        "QuickUVM Architect: the VIP agent {0} takes no reset, and this bench's top drives one into every interface — tb_top would connect it to a port {1} does not have, and quick-uvm refuses the bench. Generate the VIP with a top-driven reset (`dut.reset` and `reset: {external: true}` in its configuration), or give this bench no reset.",
        agent,
        iface ?? agent
      );
    }
    const port = reset ?? "";
    return conflict.kind === "composition"
      ? vscode.l10n.t(
          "QuickUVM Architect: the VIP agent {0} takes a reset ({1}), and the VIP's manifest does not say whether it is active low — it was generated before quick-uvm 1.8.0. A composition's top drives that reset from one of its own, at the level the VIP waits for, and quick-uvm refuses the bench. Generate the VIP again.",
          agent,
          port
        )
      : vscode.l10n.t(
          "QuickUVM Architect: the VIP agent {0} takes a reset ({1}), and this bench has no top-driven reset to connect to it — the port would float and every sequence on {0} would wait for it forever. Give this bench `reset: {external: true}`, or generate the VIP without a reset.",
          agent,
          port
        );
  }

  /**
   * Sets a subenv's `namespace` (docs/07 P5). Absent is AUTO: QuickUVM prefixes an
   * instance's classes only when the same config is composed twice or more, so a
   * block used once stays byte-identical. `custom` asks for the prefix.
   */
  async editSubenvNamespace(
    subenv: string,
    mode: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !subenv) {
      return;
    }
    let value: boolean | string | undefined;
    if (mode === "auto") {
      value = undefined;
    } else if (mode === "on") {
      value = true;
    } else if (mode === "off") {
      value = false;
    } else if (mode === "custom") {
      const prefix = await askInput({
        title: vscode.l10n.t("Class-name prefix for {0}", subenv),
        value: subenv,
        validateInput: (v) =>
          isSvName(v) ? undefined : vscode.l10n.t("not a SystemVerilog identifier, or a reserved word"),
      });
      if (!prefix) {
        return;
      }
      value = prefix;
    } else {
      return;
    }
    try {
      if (await cfg.apply((t) => ops.setSubenvNamespace(t, subenv, value))) {
        this.log.appendLine(`[actions] editSubenvNamespace ${subenv} = ${mode}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  private portOf(cfg: TbEditTarget, agent: string, port: string): QuvmPort | undefined {
    const ports = (cfg.current.agents ?? []).find((a) => a?.name === agent)?.ports;
    return [...(ports?.inputs ?? []), ...(ports?.outputs ?? []), ...(ports?.inouts ?? [])].find(
      (p) => p?.name === port
    );
  }

  /**
   * Per-port depth on an agent (docs/07 P4c). `width` routes to the existing
   * `setAgentPortWidth` (the diagram's pin gesture uses it too, so there is one
   * width path); everything else goes through `setAgentPortField`, which enforces
   * the open-drain/pullup pair and the exclusive type specifiers.
   */
  async editAgentPort(
    args: { agent?: string; port?: string; field?: string; value?: string },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const agent = args.agent ?? "";
    const port = args.port ?? "";
    if (!cfg.configUri || !agent || !port) {
      return;
    }
    let raw = args.value ?? "";
    try {
      if (args.field === "remove") {
        // docs/09 — × on a port; refused while something names it (`portUsers`)
        const mutate = (t: string): string => ops.removeAgentPort(t, agent, port);
        const go = await this.confirmMutation(cfg, mutate, {
          message: vscode.l10n.t("Remove the port {0} from agent {1}?", port, agent),
          detail: (await this.isComposedChild(cfg.configUri))
            ? vscode.l10n.t("Another bench composes this block: a connection there may name the port.")
            : undefined,
          verb: vscode.l10n.t("Remove"),
          title: vscode.l10n.t("Remove the port {0}", port),
        });
        if (go && (await cfg.apply(mutate))) {
          this.log.appendLine(`[actions] editAgentPort ${agent}.${port} removed`);
        }
        return;
      }
      if (args.field === "enum.add") {
        // docs/09 — "+" on Enum: one name or the whole list, added to what is there
        const at = this.portOf(cfg, agent, port);
        const have = enumOf(at);
        const typed = await askInput({
          title: vscode.l10n.t("Enumeration of {0}: names to add", port),
          prompt: vscode.l10n.t("NAME=value; several, separated by commas"),
          placeHolder: "IDLE=0, BUSY=1",
          validateInput: (v) => {
            const added = parseEnumPairs(v);
            if (v.trim() && !added) {
              return vscode.l10n.t("NAME=value; several, separated by commas");
            }
            const bad = added ? enumProblem({ ...at, enum: { ...have, ...added } }) : null;
            return bad && !enumProblem({ ...at, enum: have }) ? enumWhy(bad) : undefined;
          },
        });
        if (!typed?.trim()) {
          return;
        }
        args = { ...args, field: "enum" };
        raw = [...Object.entries(have).map(([k, v]) => `${k}=${v}`), typed].join(", ");
      }
      if (args.field === "width") {
        const n = Number(raw);
        if (!Number.isInteger(n) || n < 1) {
          return;
        }
        if (await cfg.apply((t) => ops.setAgentPortWidth(t, agent, port, n))) {
          this.log.appendLine(`[actions] editAgentPort ${agent}.${port}.width = ${n}`);
        }
        return;
      }
      const fields: ops.PortField[] = [
        "randomize",
        "constraint",
        "open_drain",
        "pullup",
        "enum",
        "type",
      ];
      if (!fields.includes(args.field as ops.PortField)) {
        return;
      }
      const f = args.field as ops.PortField;
      let value: string | boolean | Record<string, number> | undefined;
      if (f === "randomize" || f === "open_drain" || f === "pullup") {
        // docs/08 R16: "" is the reset — the key goes, the generator's default applies
        value = raw === "" ? undefined : raw === "true";
      } else if (f === "enum") {
        // `NAME=value, NAME=value` — the editor's one-line form for a symbolic field
        const map = parseEnumPairs(raw);
        if (!map) {
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: an enum is `NAME=value` pairs, e.g. IDLE=0, BUSY=1."
            )
          );
          return;
        }
        value = map;
      } else {
        value = raw === "" ? undefined : raw;
      }
      // an enum's value names meet across AGENTS only in a flat bench of its
      // own: a block another bench composes gets one package per agent
      const composedChild = f === "enum" ? await this.isComposedChild(cfg.configUri) : false;
      const dut = cfg.current.dut?.name;
      const rtlWidth =
        (dut ? this.getModel()?.modules[dut]?.ports.find((p) => p.name === port)?.width : null) ?? null;
      if (await cfg.apply((t) => ops.setAgentPortField(t, agent, port, f, value, { composedChild, rtlWidth }))) {
        this.log.appendLine(`[actions] editAgentPort ${agent}.${port}.${f} = ${raw || "(reset)"}`);
      }
    } catch (e) {
      // the open-drain/pullup pair and the exclusive specifiers are reported, not written
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Reset-domain authoring (docs/07 P4b). Mirrors `editClock`, with the two extra
   * invariants resets carry: under a LIST `dut.reset` names a declared DOMAIN, and
   * the single mapping's `external` flag has no list equivalent (a list is always
   * driven by the testbench top) — the ops refuse the conversions quick-uvm would
   * reject and the reasons are shown. `set external true` is also the repair of the
   * `reset-undriven` finding (src/configcheck.ts).
   */
  async editReset(
    op: string,
    args: { name?: string; field?: string; value?: string },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    try {
      let done = false;
      switch (op) {
        case "add": {
          const taken = new Set(
            (Array.isArray(cfg.current.reset) ? cfg.current.reset : [])
              .map((d) => (d as { name?: string }).name)
              .filter(Boolean)
          );
          taken.add(cfg.current.dut?.reset || "rst_n");
          const noList =
            Array.isArray(cfg.current.reset) && cfg.current.reset.length
              ? null
              : compositionForbids(cfg.current, "reset-list");
          if (noList) {
            void vscode.window.showErrorMessage(vscode.l10n.t("QuickUVM Architect: {0}", `a reset domain — ${noList}`));
            return;
          }
          const name = await askInput({
            title: vscode.l10n.t("New reset domain"),
            value: "srst_n",
            validateInput: (v) =>
              !isSvName(v)
                ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
                : taken.has(v)
                  ? vscode.l10n.t("a reset domain with this name already exists")
                  : undefined,
          });
          if (!name) {
            return;
          }
          done = await cfg.apply((t) => ops.addResetDomain(t, name));
          break;
        }
        case "remove":
          done = await cfg.apply((t) => ops.removeResetDomain(t, args.name ?? ""));
          break;
        case "collapse":
          done = await cfg.apply((t) => ops.collapseResets(t));
          break;
        case "clear":
          // the `reset-undriven` repair where the top cannot drive the reset
          done = await cfg.apply((t) => ops.clearDutReset(t));
          break;
        case "set": {
          const f = args.field as ops.ResetField;
          const raw = args.value ?? "";
          const value: string | boolean | undefined =
            f === "active_low" || f === "external"
              ? raw === "true"
              : raw === ""
                ? undefined
                : raw;
          done = await cfg.apply((t) => ops.setResetDomainField(t, args.name ?? "", f, value));
          break;
        }
        default:
          return;
      }
      if (done) {
        this.log.appendLine(`[actions] editReset ${op} ${args.name ?? ""}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Rich functional-coverage authoring (docs/07 P3b). One entry point for every
   * gesture of the nested editor, so the webview needs a single message: `op` selects
   * the mutation, the rest are its arguments. Each op maps to a yamlops function that
   * edits the entry IN PLACE — hand-written keys the editor does not author
   * (illegal_bins, transitions, cross bins) are never rewritten away.
   */
  async editCoverage(
    op: string,
    args: { agent?: string; field?: string; bin?: string; spec?: string; fields?: string[]; value?: string },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const agent = args.agent ?? "";
    if (!cfg.configUri || !agent) {
      return;
    }
    const field = args.field ?? "";
    try {
      let done = false;
      switch (op) {
        case "upgrade":
          done = await cfg.apply((t) => ops.upgradeCoverage(t, agent, field));
          break;
        case "downgrade": {
          const mutate = (t: string): string => ops.downgradeCoverage(t, agent);
          const go = await this.confirmMutation(cfg, mutate, {
            message: vscode.l10n.t(
              "Drop the covergroup content for {0}? The agent keeps its coverage collector, but the coverpoints, bins and crosses go.",
              agent
            ),
            verb: vscode.l10n.t("Drop"),
            title: vscode.l10n.t("Drop the covergroup content for {0}", agent),
          });
          if (!go) {
            return;
          }
          done = await cfg.apply(mutate);
          break;
        }
        case "pickCoverpoints": {
          // docs/09 — "+" on Coverpoints: several fields at once; the first one of a
          // bare entry makes it a model (`upgradeCoverage`)
          const entry = (cfg.current.analysis?.coverage ?? []).find((c) => coveredAgent(c) === agent);
          const free = coverpointCandidates(
            (cfg.current.agents ?? []).find((a) => a?.name === agent),
            isRich(entry) ? entry : {}
          );
          const picked = await askPick(free, {
            canPickMany: true,
            title: vscode.l10n.t("Coverpoints of {0}: the fields to cover", `${agent}_cov`),
          });
          if (!picked?.length) {
            return;
          }
          done = await cfg.apply((t) => {
            const [first, ...rest] = picked;
            const start = isRich(entry)
              ? ops.addCoverpoint(t, agent, first)
              : ops.upgradeCoverage(t, agent, first);
            return rest.reduce((text, f) => ops.addCoverpoint(text, agent, f), start);
          });
          break;
        }
        case "pickCross": {
          const model = (cfg.current.analysis?.coverage ?? []).find((c) => coveredAgent(c) === agent);
          if (!isRich(model)) {
            return;
          }
          const declared = (model.coverpoints ?? [])
            .map((c) => c.field)
            .filter((f): f is string => Boolean(f));
          const picked = await askPick(declared, {
            canPickMany: true,
            title: vscode.l10n.t("New cross of {0}: two or more coverpoints", `${agent}_cov`),
          });
          if (!picked?.length) {
            return;
          }
          const why = crossBlockers(model, picked);
          if (why.length) {
            throw new Error(why.join(" · "));
          }
          done = await cfg.apply((t) => ops.addCross(t, agent, picked));
          break;
        }
        case "askBin": {
          const covered = (cfg.current.agents ?? []).find((a) => a?.name === agent);
          const typed = await askInput({
            title: vscode.l10n.t("New bin of {0}", field),
            prompt: vscode.l10n.t("name = one value (5), an inclusive range (0..7) or a list (1, 2, 3)"),
            placeHolder: "low = 0..7",
            validateInput: (v) => {
              const [bin, text] = splitNamed(v);
              const spec = parseBinSpec(text);
              if (!isSvName(bin)) {
                return vscode.l10n.t("not a SystemVerilog identifier, or a reserved word");
              }
              if (!spec) {
                return vscode.l10n.t("name = one value (5), an inclusive range (0..7) or a list (1, 2, 3)");
              }
              const bad = binProblem(covered, field, spec);
              return bad ? coverpointWhy(field, bad) : undefined;
            },
          });
          const [bin, raw] = splitNamed(typed ?? "");
          const spec = parseBinSpec(raw);
          if (!spec) {
            return;
          }
          done = await cfg.apply((t) => ops.setCoverageBin(t, agent, field, bin, spec));
          break;
        }
        case "addCoverpoint":
          done = await cfg.apply((t) => ops.addCoverpoint(t, agent, field));
          break;
        case "removeCoverpoint":
          done = await cfg.apply((t) => ops.removeCoverpoint(t, agent, field));
          break;
        case "setBin": {
          const spec = parseBinSpec(args.spec ?? "");
          if (!spec || !args.bin) {
            void vscode.window.showWarningMessage(
              vscode.l10n.t(
                "QuickUVM Architect: a bin is one value (5), an inclusive range (0..7) or a list (1, 2, 3)."
              )
            );
            return;
          }
          done = await cfg.apply((t) =>
            ops.setCoverageBin(t, agent, field, args.bin as string, spec)
          );
          break;
        }
        case "removeBin":
          done = await cfg.apply((t) =>
            ops.removeCoverageBin(t, agent, field, args.bin ?? "")
          );
          break;
        case "addCross":
          done = await cfg.apply((t) => ops.addCross(t, agent, args.fields ?? []));
          break;
        case "removeCross":
          done = await cfg.apply((t) => ops.removeCross(t, agent, args.value ?? ""));
          break;
        case "goal": {
          const raw = args.value ?? "";
          const goal = raw === "" ? undefined : Number(raw);
          done = await cfg.apply((t) => ops.setCoverageGoal(t, agent, goal));
          break;
        }
        default:
          return;
      }
      if (done) {
        this.log.appendLine(`[actions] editCoverage ${op} ${agent}${field ? "." + field : ""}`);
      }
    } catch (e) {
      // the couplings QuickUVM enforces (one coverpoint per field, >= 1 coverpoint,
      // goal is a percent) are reported rather than written and rejected later
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /** Adds a test to `tests[]` (docs/07 P2); the name is confirmed by the user. */
  async addTest(cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    const taken = new Set((cfg.current.tests ?? []).map((t) => t.name));
    const sequences = this.librarySequenceNames(cfg);
    const runs = new Set(regressRuns(cfg.current).map((r) => r.name));
    const name = await askInput({
      title: vscode.l10n.t("New test"),
      value: `${cfg.current.dut?.name ?? "dut"}_test`,
      validateInput: (v) =>
        !isSvName(v)
          ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
          : Actions.hasFileName(taken, v)
            ? vscode.l10n.t("a test with this name already exists")
            : Actions.hasFileName(sequences, v)
              ? vscode.l10n.t("a sequence has this name — a test and a sequence are both classes")
              : Actions.hasFileName(runs, v)
                ? vscode.l10n.t("a run of the regression has this name (`regress.runs`)")
                : this.nameTaken(cfg, (c) => ({ ...c, tests: [...(c.tests ?? []), { name: v }] })),
    });
    if (!name) {
      return;
    }
    if (await cfg.apply((t) => ops.addTest(t, name))) {
      this.log.appendLine(`[actions] addTest ${name}`);
    }
  }

  /**
   * Removes a test. Removing the LAST one drops the whole `tests:` key, and the bench
   * falls back to QuickUVM's default `test1` — the user is told, because the
   * alternative (`tests: []`) is accepted and yields a bench with nothing to run.
   */
  async removeTest(name: string, cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri || !name) {
      return;
    }
    const last = (cfg.current.tests ?? []).length <= 1;
    const runs = regressRuns(cfg.current).filter((r) => r.test === name).length;
    const mutate = (t: string): string => ops.removeTest(t, name);
    const go = await this.confirmMutation(cfg, mutate, {
      message: last
        ? vscode.l10n.t(
            "Remove the last test ({0})? The bench falls back to QuickUVM's default test1 — it is never left without a test.",
            name
          )
        : vscode.l10n.t("Remove the test {0}?", name),
      detail: runs
        ? vscode.l10n.t("The regression's own runs of it (`regress.runs`) go too: {0}.", String(runs))
        : undefined,
      verb: vscode.l10n.t("Remove"),
      title: vscode.l10n.t("Remove the test {0}", name),
    });
    if (!go) {
      return;
    }
    if (await cfg.apply(mutate)) {
      this.log.appendLine(`[actions] removeTest ${name}${last ? " (last)" : ""}`);
    }
  }

  /** Edits one field of a test (`num_items`, `seeds`, `vseq`; `sequence` and
   *  `sequence.count` go to `editTestSequence`); empty ⇒ default. */
  async editTest(
    name: string,
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !name) {
      return;
    }
    if (field === "sequence" || field === "sequence.count") {
      return this.editTestSequence(name, field, raw, cfg);
    }
    const fields: ops.TestField[] = ["num_items", "seeds", "vseq"];
    if (!fields.includes(field as ops.TestField)) {
      return;
    }
    const f = field as ops.TestField;
    let value: string | number | undefined;
    if (raw === "") {
      value = undefined;
    } else if (f === "num_items" || f === "seeds") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < (f === "seeds" ? 1 : 0)) {
        return;
      }
      value = n;
    } else {
      value = raw;
    }
    try {
      const composedChild = f !== "seeds" && (await this.isComposedChild(cfg.configUri));
      if (await cfg.apply((t) => ops.setTestField(t, name, f, value, { composedChild }))) {
        this.log.appendLine(`[actions] editTest ${name}.${field} = ${raw || "(reset)"}`);
      }
    } catch (e) {
      // e.g. `seeds` with no `regress:` block — refused rather than written
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  // ------------------------------- `knobs:`, the declared configuration fields

  /** the configurations of the composed blocks and of the VIPs: read for the ACTIVE file */
  blocksOf(cfg: Pick<TbEditTarget, "configUri">): Record<string, QuvmConfig> | undefined {
    return cfg.configUri?.toString() === this.config.configUri?.toString() ? this.config.childConfigs : undefined;
  }

  /** What quick-uvm refuses of a configuration that an input box would write: of this
   *  field, `index` of its list (`labels`: only of these values), or anything else that
   *  the edit adds. */
  private knobRefused(cfg: TbEditTarget, after: QuvmConfig, container: string, index: number, labels?: string[]): string | undefined {
    const blocks = this.blocksOf(cfg);
    // (`after` has the container's fields read whole: what is compared is read so too)
    const before = withFields(cfg.current, container, (list) => [...list]);
    const bad =
      knobProblemAt(after, blocks, container, index, undefined, labels) ?? newKnobProblem(before, after, blocks);
    const taken = bad ? null : newNameProblem(before, after, blocks);
    return bad ? knobWhy(bad, vscode.l10n) : taken ? nameTakenMessage({ ...taken }) : undefined;
  }

  /** The type of a field with what it needs, asked one after the other: the width or the
   *  values, then a default, unless `had` has one that fits. `judge`: the refusal of a
   *  field so filled in. */
  private async askKnobForm(
    kind: string,
    address: string,
    had: unknown,
    judge: (k: QuvmKnob) => string | undefined
  ): Promise<Pick<ops.KnobSpec, "width" | "type" | "enum" | "default"> | undefined> {
    /** the field as typed so far, with a default that fits whatever it is */
    const filled = (k: QuvmKnob): QuvmKnob => {
      const form = knobForm({ ...k, name: "x", default: 0 });
      const fits = form && knobValue(form, had) !== null && had !== undefined;
      return { ...k, default: fits ? had : form?.kind === "enum" ? form.labels[0] : 0 };
    };
    let spec: Pick<ops.KnobSpec, "width" | "type" | "enum">;
    if (kind === "width") {
      const typed = await askInput({
        title: vscode.l10n.t("Width of {0}, in bits", address),
        prompt: vscode.l10n.t("1 to 64; an unsigned number"),
        value: "8",
        validateInput: (v) => (v.trim() ? judge(filled({ width: v.trim() as unknown as number })) : undefined),
      });
      if (!typed?.trim()) {
        return undefined;
      }
      spec = { width: typed.trim() };
    } else if (kind === "enum") {
      const typed = await this.askKnobValues(address, {}, (values) => judge(filled({ enum: values })));
      if (!typed) {
        return undefined;
      }
      spec = { enum: typed };
    } else {
      spec = { type: "int" };
    }
    const now = filled(spec as QuvmKnob);
    if (had !== undefined && now.default === had) {
      return { ...spec, default: had as string | number };
    }
    const form = knobForm({ ...now, name: "x" });
    const value =
      form &&
      (await this.askKnobValue(vscode.l10n.t("Default of {0}", address), form, form.kind === "enum" ? null : "0", (v) =>
        judge({ ...(spec as QuvmKnob), default: v })
      ));
    return value ? { ...spec, default: value } : undefined;
  }

  private async askKnobValues(
    address: string,
    have: Record<string, number>,
    judge: (values: Record<string, number>) => string | undefined
  ): Promise<Record<string, number | string> | undefined> {
    const typed = await askInput({
      title: vscode.l10n.t("Values of {0}", address),
      prompt: vscode.l10n.t("names separated by commas; each may have its number: `slow=1`"),
      placeHolder: "fast, slow",
      validateInput: (v) => {
        const read = parseKnobValues(v, have);
        return !v.trim()
          ? undefined
          : read === null
            ? vscode.l10n.t("names separated by commas; each may have its number: `slow=1`")
            : typeof read === "string"
              ? vscode.l10n.t('the value "{0}" is there already', read)
              : judge(read as Record<string, number>);
      },
    });
    const read = typed?.trim() ? parseKnobValues(typed, have) : null;
    return read && typeof read !== "string" ? read : undefined;
  }

  /** one value of a field: a choice among the names, or a number */
  private async askKnobValue(
    title: string,
    form: KnobForm,
    value: string | null,
    judge: (v: string) => string | undefined
  ): Promise<string | undefined> {
    if (form.kind === "enum") {
      const items = form.labels.map((label) => ({ label, description: label === value ? vscode.l10n.t("the default") : undefined }));
      return (await askPick(items, { title }))?.label;
    }
    const typed = await askInput({
      title,
      prompt: vscode.l10n.t("a number from {0} to {1}", String(form.low), String(form.high)),
      value: value ?? "",
      validateInput: (v) => (v.trim() ? judge(v.trim()) : undefined),
    });
    return typed?.trim() || undefined;
  }

  /** declares a field: its name, its type, what that needs, its default */
  private async addKnob(container: string, cfg: TbEditTarget): Promise<boolean> {
    const vip = (cfg.current.agents ?? []).some((a) => a?.name === container && a.from_vip);
    const no = !ops.declaresKnobs()
      ? knobsNeedWhy(ops.generatorVersion(), vscode.l10n)
      : vip
        ? knobWhy({ why: "vip", container, at: [] }, vscode.l10n)
        : cfg.current.kind === "vip" && (container === "env" || container === "test")
          ? knobWhy({ why: "vip", at: [] }, vscode.l10n)
          : mergedWhy(cfg.current, { container }, vscode.l10n) ?? ops.knobAddBlocker(await cfg.readText(), { container });
    // what refuses a field whatever its name is: asked with one that nobody has
    const never = no ? null : noKnobAt(cfg.current, container, this.blocksOf(cfg));
    const why =
      no ??
      (never
        ? knobWhy(never, vscode.l10n)
        : this.nameTaken(cfg, (c) => withFields(c, container, (list) => [...list, { name: "a_new_field", width: 1, default: 0 }])));
    if (why) {
      void vscode.window.showWarningMessage(vscode.l10n.t("QuickUVM Architect: {0}", why));
      return false;
    }
    const judge = (knob: QuvmKnob): string | undefined => {
      let at = 0;
      const after = withFields(cfg.current, container, (list) => ((at = list.length), [...list, knob]));
      return this.knobRefused(cfg, after, container, at);
    };
    const name = await askInput({
      title:
        container === "env"
          ? vscode.l10n.t("New configuration field of the environment")
          : container === "test"
            ? vscode.l10n.t("New configuration field of the tests")
            : vscode.l10n.t("New configuration field of agent {0}", container),
      prompt: vscode.l10n.t("its name in the configuration class; a test sets it as {0}", `${container}.<name>`),
      placeHolder: "idle_cycles",
      validateInput: (v) => (v ? judge({ name: v, width: 1, default: 0 }) : undefined),
    });
    if (!name) {
      return false;
    }
    const address = `${container}.${name}`;
    const type = await askPick(
      [
        { kindOf: "width", label: vscode.l10n.t("Unsigned number"), detail: vscode.l10n.t("1 to 64 bits") },
        { kindOf: "int", label: vscode.l10n.t("Signed number"), detail: vscode.l10n.t("`int`, 32 bits") },
        { kindOf: "enum", label: vscode.l10n.t("Enumeration"), detail: vscode.l10n.t("one of a few names") },
      ],
      { title: vscode.l10n.t("Type of {0}", address) }
    );
    const spec = type && (await this.askKnobForm(type.kindOf, address, undefined, (k) => judge({ ...k, name })));
    return spec ? cfg.apply((t) => ops.addKnob(t, container, { name, ...spec }, { blocks: this.blocksOf(cfg) })) : false;
  }

  /** the knob gestures, one after another: each reads what the one before it left */
  private lastKnob: Promise<void> = Promise.resolve();
  /** how many fields, and values of them, were renamed: `config/full` carries the number
   *  with the names, and an edit says it back (`seen`) */
  renames = 0;
  /** ... the last ones, in order: an edit made on a panel that did not show the new name
   *  yet says the old one */
  private readonly knobRenames: { n: number; file: string; address: string; label?: string; to: string }[] = [];

  /** Waits for the knob gestures before this one. `hold`: the next ones wait for it, until
   *  the function returned is called (not one that asks the user something: it may wait). */
  private async knobTurn(hold: boolean): Promise<() => void> {
    const before = this.lastKnob;
    let end = (): void => undefined;
    if (hold) {
      this.lastKnob = new Promise((done) => (end = done));
    }
    await before;
    return end;
  }

  /** writes a rename, and remembers it. (Counted first: the configuration that the edit
   *  sends to the panels has the number with the new name.) */
  private async applyRename(
    cfg: TbEditTarget,
    what: { address: string; label?: string; to: string },
    mutate: (t: string) => string
  ): Promise<boolean> {
    const r = { n: ++this.renames, file: cfg.configUri?.toString() ?? "", ...what };
    this.knobRenames.push(r);
    const done = await cfg.apply(mutate);
    if (!done) {
      this.knobRenames.splice(this.knobRenames.indexOf(r), 1);
    } else if (this.knobRenames.length > 50) {
      this.knobRenames.shift();
    }
    return done;
  }

  /** A field, and a value of it, by the names they have now: what was renamed after the
   *  first `seen` renames is followed. A name that the file has (`test`: also as an address
   *  this test gives) is what it says. */
  private calledNow(cfg: TbEditTarget, seen: number, address: string, label = "", test?: string): { address: string; label: string } {
    const { fields } = knobView(cfg.current, this.blocksOf(cfg));
    const labels = (of: string): string[] => Object.keys((fields.get(of)?.knob.enum as object | null | undefined) ?? {});
    let now = { address, label };
    for (const r of this.knobRenames.filter((x) => x.n > seen && x.file === cfg.configUri?.toString())) {
      if (r.address === now.address && (r.label === undefined || r.label === now.label)) {
        now = r.label === undefined ? { ...now, address: r.to } : { ...now, label: r.to };
      }
    }
    const given = test !== undefined && knobUses(cfg.current).some((u) => u.test === test && u.address === address);
    const at = given || fields.has(address) || !fields.has(now.address) ? address : now.address;
    return { address: at, label: !label || labels(at).includes(label) || !labels(at).includes(now.label) ? label : now.label };
  }

  /** a field that is declared in this file, and its place in the list (`nth`: of several
   *  of one name) */
  private ownKnob(cfg: TbEditTarget, container: string, name: string, nth: number): { knob?: QuvmKnob; index: number; twins: number } {
    const c = cfg.current;
    const list: unknown =
      container === "env" || container === "test" ? c.knobs?.[container] : c.agents?.find((a) => a?.name === container)?.knobs;
    const all = (Array.isArray(list) ? (list as (QuvmKnob | null)[]) : []).flatMap((it, index) => {
      const knob = it && typeof it === "object" ? flatKnob(it) : null;
      return knob && String(knob.name) === name ? [{ knob, index }] : [];
    });
    return { ...(all[nth] ?? { index: -1 }), twins: all.length - 1 };
  }

  /**
   * A declared configuration field of an agent, of the environment (`env`) or of the
   * tests (`test`): docs/05 has the operations. Values come as they were typed. What
   * the mutation refuses is not written, and is said.
   */
  async editKnob(
    args: { op?: string; container?: string; name?: string; value?: string; label?: string; nth?: number; seen?: number },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const { op = "", container = "", seen = this.renames } = args;
    let { value = "" } = args;
    if (!cfg.configUri || !container || (op !== "add" && !args.name)) {
      return;
    }
    const end = await this.knobTurn(!["add", "type", "addValues", "remove"].includes(op));
    try {
      if (op === "add") {
        if (await this.addKnob(container, cfg)) {
          this.log.appendLine(`[actions] editKnob add ${container}`);
        }
        return;
      }
      const isDefault = op === "default"; // (of an enumeration: the name of a value)
      const now = this.calledNow(cfg, seen, `${container}.${args.name}`, isDefault ? value.trim() : args.label);
      const name = now.address.slice(container.length + 1);
      value = isDefault ? now.label : value;
      if (await this.changeKnob(op, container, name, value, now.label, Number(args.nth ?? 0), cfg)) {
        this.log.appendLine(`[actions] editKnob ${op} ${now.address}${value ? ` = ${value}` : ""}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message));
    } finally {
      end();
    }
  }

  /** every operation of `editKnob` but `add`; whether something was written */
  private async changeKnob(
    op: string,
    container: string,
    name: string,
    value: string,
    label: string,
    nth: number,
    cfg: TbEditTarget
  ): Promise<boolean> {
    const address = `${container}.${name}`;
    const to = value.trim();
    const { knob: was, twins } = this.ownKnob(cfg, container, name, nth);
    const uses = twins > 0 ? [] : knobUses(cfg.current).filter((u) => u.address === address);
    if (op === "remove") {
      return this.removeKnob(container, name, nth, cfg);
    }
    if (op === "rename") {
      const what = { address, to: `${container}.${to}` };
      if (!to || !(await this.applyRename(cfg, what, (t) => ops.renameKnob(t, container, name, to, { nth })))) {
        return false;
      }
      await this.saidRenamed(container, name, to, uses.length, cfg);
      return true;
    }
    if (op === "renameValue") {
      const what = { address, label, to };
      if (!to || !(await this.applyRename(cfg, what, (t) => ops.renameKnobValue(t, container, name, label, to, { nth })))) {
        return false;
      }
      await this.saidRenamed(container, name, to, uses.filter((u) => u.value === label).length, cfg, label);
      return true;
    }
    const patch = await this.knobPatch(op, container, name, nth, value, label, cfg);
    if (!patch || !(await cfg.apply((t) => ops.editKnob(t, container, name, patch, { nth })))) {
      return false;
    }
    await this.saidNarrowed(container, address, was, this.ownKnob(cfg, container, name, nth).knob, cfg);
    return true;
  }

  /** What a field no longer takes: a value's name that is in the user's code, and the
   *  tests of a bench that composes this one, which this file does not have. */
  private async saidNarrowed(
    container: string,
    address: string,
    was: QuvmKnob | undefined,
    now: QuvmKnob | undefined,
    cfg: TbEditTarget
  ): Promise<void> {
    if (!knobNarrowed(was, now)) {
      return;
    }
    const left = Object.keys(now?.enum ?? {});
    for (const label of Object.keys(was?.enum ?? {}).filter((l) => !left.includes(l))) {
      if ((await this.writtenAt(label, cfg))?.length) {
        void this.sayWithCode(vscode.l10n.t('QuickUVM Architect: {0} no longer has the value "{1}".', address, label), label, cfg);
      }
    }
    if (container !== "test" && (await this.isComposedChild(cfg.configUri))) {
      this.warnParentValues(container === "env" ? address.slice(4) : address);
    }
  }

  /** what an operation of `editKnob` changes of the field; the host asks for the rest */
  private async knobPatch(
    op: string,
    container: string,
    name: string,
    nth: number,
    value: string,
    label: string,
    cfg: TbEditTarget
  ): Promise<ops.KnobPatch | undefined> {
    const address = `${container}.${name}`;
    const { knob, index } = this.ownKnob(cfg, container, name, nth);
    const values = knob?.enum && typeof knob.enum === "object" ? knob.enum : {};
    /** what is refused of the configuration with this field's type and default as given */
    const judge = (k: QuvmKnob, labels?: string[]): string | undefined =>
      this.knobRefused(
        cfg,
        withFields(cfg.current, container, (list) =>
          list.map((f, i) => (i === index ? { name, description: f.description, default: f.default, ...k } : f))
        ),
        container,
        index,
        labels
      );
    switch (op) {
      case "default":
        return { default: value.trim() };
      case "description":
        return { description: value };
      case "width":
        return { form: { width: value.trim() } };
      case "type": {
        const own = container === "env" || container === "test" ? cfg.current.knobs?.[container] : cfg.current.agents?.find((a) => a?.name === container)?.knobs;
        const no = mergedType(own?.[index], value, address, vscode.l10n);
        if (no) {
          throw new Error(no); // (`editKnob` says it)
        }
        // no width and no list of names could take these: said before they are asked for
        const held = knobMisfits(cfg.current, address, value);
        if (held.length) {
          throw new Error(
            vscode.l10n.t(
              "{0} cannot change its type while it is given values that the new one does not take: {1}. Take these values away first.",
              address,
              held.map((u) => `${u.run !== undefined ? `run ${u.run}` : u.test} = ${String(u.value)}`).join(", ")
            )
          );
        }
        const { default: def, ...form } = (await this.askKnobForm(value, address, knob?.default, judge)) ?? {};
        return def === undefined ? undefined : { form, ...(def === knob?.default ? {} : { default: def }) };
      }
      case "addValues": {
        const more = await this.askKnobValues(address, values, (read) =>
          judge({ enum: { ...values, ...read } }, Object.keys(read))
        );
        return more && { add: more };
      }
      case "setValue":
        return { set: { [label]: value.trim() } };
      case "removeValue":
        return { drop: [label] };
      default:
        return undefined;
    }
  }

  /** removes a field, after a question that names what goes with it */
  private async removeKnob(container: string, name: string, nth: number, cfg: TbEditTarget): Promise<boolean> {
    const address = `${container}.${name}`;
    // of two fields of one name one stays, and the values the tests give with it
    const stays = this.ownKnob(cfg, container, name, nth).twins > 0;
    const gone = stays ? { tests: [], runs: [], removedRuns: [] } : knobCascade(cfg.current, address);
    const users = [...gone.tests.map((n) => `"${n}"`), ...gone.runs.map((n) => vscode.l10n.t('run "{0}"', n))];
    const also = [
      ...(users.length ? [vscode.l10n.t("the values given to it in {0}", users.join(", "))] : []),
      ...gone.removedRuns.map((run) =>
        vscode.l10n.t('run "{0}" of the regression, which sets only its configuration fields', run)
      ),
    ];
    const composed = !stays && container !== "test" && (await this.isComposedChild(cfg.configUri));
    const mutate = (t: string): string => ops.removeKnob(t, container, name, { nth });
    const go = await this.confirmMutation(cfg, mutate, {
      message: stays
        ? vscode.l10n.t("Remove one of the configuration fields named {0} (number {1} in the file)?", address, String(nth + 1))
        : vscode.l10n.t("Remove the configuration field {0}?", address),
      detail:
        [
          stays ? vscode.l10n.t("Another field of this name stays, and with it the values that the tests give to {0}.", address) : "",
          also.length ? vscode.l10n.t("This also removes: {0}.", also.join(", ")) : "",
          composed
            ? vscode.l10n.t("Another bench composes this configuration. The values its tests give to the field are in its own file and stay there, and quick-uvm will refuse them.")
            : "",
          stays ? "" : await this.wordInCode(name, cfg),
        ]
          .filter(Boolean)
          .join("\n") || undefined,
      verb: vscode.l10n.t("Remove"),
      title: vscode.l10n.t("Remove the configuration field {0}", address),
    });
    return go && (await cfg.apply(mutate));
  }

  /** where the user's code has a word; null where it is not known (the files are the
   *  ACTIVE configuration's) */
  private async writtenAt(word: string, cfg: TbEditTarget): Promise<Written[] | null> {
    const active = cfg.configUri?.toString() === this.config.configUri?.toString();
    return (active ? await this.writtenWhere?.(word) : null) ?? null;
  }

  /** ... as a sentence; "" where it is not known */
  private async wordInCode(word: string, cfg: TbEditTarget): Promise<string> {
    const at = await this.writtenAt(word, cfg);
    if (!at) {
      return "";
    }
    if (!at.length) {
      return vscode.l10n.t('The word "{0}" is not in the code you wrote in the generated files.', word);
    }
    const shown = at.slice(0, 5).map((s) => `${s.file} (${s.section})`);
    return at.length > shown.length
      ? vscode.l10n.t('The word "{0}" is in the code you wrote in {1} and {2} more.', word, shown.join(", "), String(at.length - shown.length))
      : vscode.l10n.t('The word "{0}" is in the code you wrote in {1}.', word, shown.join(", "));
  }

  /** A message, and where the user's code has the word it is about: with a button that
   *  opens the first place. (A notification without buttons is cut to one line, and the
   *  place is at its end.) */
  private async sayWithCode(said: string, word: string, cfg: TbEditTarget): Promise<void> {
    const where = await this.wordInCode(word, cfg);
    const [first] = (await this.writtenAt(word, cfg)) ?? [];
    if (!first) {
      void vscode.window.showInformationMessage(where ? `${said} ${where}` : said);
      return;
    }
    const open = vscode.l10n.t("Open {0}", first.file);
    if ((await vscode.window.showWarningMessage(`${said} ${where}`, open)) === open) {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(first.path));
      const text = doc.getText();
      const section = Math.max(0, text.search(new RegExp(`custom[ \\t]+${first.section}[ \\t]+begin`)));
      const at = doc.positionAt(section + Math.max(0, text.slice(section).search(wholeWord(word))));
      await vscode.window.showTextDocument(doc, { selection: new vscode.Range(at, at), viewColumn: vscode.ViewColumn.Beside });
    }
  }

  /** `label`: the value of the field's enumeration that got the name `to`, not the field */
  private async saidRenamed(container: string, name: string, to: string, uses: number, cfg: TbEditTarget, label?: string): Promise<void> {
    const note = refsNote(uses);
    const address = `${container}.${name}`;
    const said =
      label === undefined
        ? vscode.l10n.t(
            'QuickUVM Architect: configuration field "{0}" renamed to "{1}"{2}. Code that uses the old name is not changed.',
            address,
            to,
            note
          )
        : vscode.l10n.t(
            'QuickUVM Architect: value "{0}" of configuration field "{1}" renamed to "{2}"{3}. Code that uses the old name is not changed.',
            label,
            address,
            to,
            note
          );
    void this.sayWithCode(said, label ?? name, cfg);
    if (container !== "test" && (await this.isComposedChild(cfg.configUri))) {
      const there = container === "env" ? name : address;
      if (label === undefined) {
        this.warnParentAddresses(there);
      } else {
        this.warnParentValues(there, label);
      }
    }
  }

  /** the addresses of this file's things in a bench that composes it are in that file */
  private warnParentAddresses(name: string): void {
    void vscode.window.showWarningMessage(
      vscode.l10n.t(
        "QuickUVM Architect: this configuration is composed as a subenv of another bench — the references there (<subenv>.{0}) are not updated; rename them in the parent config.",
        name
      )
    );
  }

  /** ... and so are the values its tests give to a field of this file, which may take
   *  fewer of them now (`value`: this one has another name) */
  private warnParentValues(address: string, value?: string): void {
    void vscode.window.showWarningMessage(
      value === undefined
        ? vscode.l10n.t(
            "QuickUVM Architect: this configuration is composed as a subenv of another bench, whose tests are in its own file — quick-uvm will refuse a value there that {0} no longer takes.",
            address
          )
        : vscode.l10n.t(
            'QuickUVM Architect: this configuration is composed as a subenv of another bench — a test there that gives {0} the value "{1}" is not updated; change it in the parent config.',
            address,
            value
          )
    );
  }

  /** The value one test gives to a configuration field, by address: `add` asks for both,
   *  `set` writes what was typed, `clear` gives the field its default again. */
  async editTestKnob(
    args: { op?: string; test?: string; address?: string; value?: string; seen?: number },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const { op = "", test = "", value = "", seen = this.renames } = args;
    if (!cfg.configUri || !test || (op !== "add" && !args.address)) {
      return;
    }
    const done = await this.knobTurn(op !== "add");
    try {
      const now = this.calledNow(cfg, seen, args.address ?? "", value.trim(), test);
      let { address } = now;
      let typed: string | null | undefined = op === "clear" ? null : now.label;
      if (op === "add") {
        const asked = await this.askTestKnob(test, cfg);
        if (!asked) {
          return;
        }
        [address, typed] = asked;
      }
      if (typed !== "" && (await cfg.apply((t) => ops.setTestKnob(t, test, address, typed)))) {
        this.log.appendLine(`[actions] editTestKnob ${test}: ${address} = ${typed ?? "(the default)"}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message));
    } finally {
      done();
    }
  }

  /** the address and the value of a test's new entry */
  private async askTestKnob(test: string, cfg: TbEditTarget): Promise<[string, string] | undefined> {
    const no = !ops.declaresKnobs()
      ? knobsNeedWhy(ops.generatorVersion(), vscode.l10n)
      : mergedWhy(cfg.current, { test }, vscode.l10n) ?? ops.knobAddBlocker(await cfg.readText(), { test });
    if (no) {
      void vscode.window.showWarningMessage(vscode.l10n.t("QuickUVM Architect: {0}", no));
      return undefined;
    }
    const blocks = this.blocksOf(cfg);
    const { free, unread } = testValues(cfg.current, test, blocks, vscode.l10n);
    /** what quick-uvm refuses of the value, or of the address */
    const judge = (address: string, v: string): string | undefined => {
      const tests = (cfg.current.tests ?? []).map((t) =>
        t?.name === test ? { ...t, knobs: { ...t.knobs, [address]: v } } : t
      );
      const bad = knobProblems({ ...cfg.current, tests }, blocks).find((p) => p.test === test && p.address === address);
      return bad && knobWhy(bad, vscode.l10n);
    };
    const items: (vscode.QuickPickItem & { field?: KnobField })[] = free.map(({ field, home }) => ({
      field,
      label: field.address,
      description: knobSummary(field, vscode.l10n),
      // (the line is cut at the width of the list: where it is declared comes first)
      detail: [home, typeof field.knob.description === "string" && field.knob.description].filter(Boolean).join(" · ") || undefined,
    }));
    if (unread.length) {
      items.push({
        label: vscode.l10n.t("Another address…"),
        detail: vscode.l10n.t("the configuration of {0} was not read: a field of it can be given by its address", unread.join(", ")),
      });
    }
    if (!items.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: there is no configuration field that {0} does not give a value yet.", test)
      );
      return undefined;
    }
    const pick = await askPick(items, {
      title: vscode.l10n.t("Configuration of {0}: which field?", test),
      matchOnDescription: true,
      matchOnDetail: true,
    });
    if (!pick) {
      return undefined;
    }
    const address =
      pick.field?.address ??
      (await askInput({
        title: vscode.l10n.t("Address of the configuration field"),
        placeHolder: `${unread[0]}.<field>`,
        validateInput: (v) =>
          !v.trim() ? undefined : isAddress(v.trim()) ? judge(v.trim(), "0") : vscode.l10n.t("an address is names with dots between them: {0}", `${unread[0]}.<field>`),
      }))?.trim();
    if (!address) {
      return undefined;
    }
    const form = pick.field?.form ?? null;
    const now = pick.field && knobShown(form, pick.field.knob.default);
    const title = vscode.l10n.t("{0} in {1}", address, test);
    const typed = form
      ? await this.askKnobValue(title, form, now ?? null, (v) => judge(address, v))
      : (await askInput({ title, prompt: vscode.l10n.t("a number, or the name of a value: quick-uvm checks it") }))?.trim();
    return typed ? [address, typed] : undefined;
  }

  // --------------------------------------- the sequence library (D28, QuickUVM S2)

  /** the kinds of a library sequence, as the QuickPick offers them */
  private sequenceKindItems(): (vscode.QuickPickItem & { seqKind: ops.SequenceKind })[] {
    return [
      {
        seqKind: "random",
        label: vscode.l10n.t("Random"),
        detail: vscode.l10n.t("N randomized items — complete as generated"),
      },
      {
        seqKind: "incrementing",
        label: vscode.l10n.t("Incrementing"),
        detail: vscode.l10n.t("steps one plain field 0, 1, 2, … — complete as generated"),
      },
      {
        seqKind: "directed",
        label: vscode.l10n.t("Directed"),
        detail: vscode.l10n.t("a skeleton: you write its body in the generated file"),
      },
      {
        seqKind: "reset",
        label: vscode.l10n.t("Reset"),
        detail: vscode.l10n.t("a skeleton for a reset sequence: you write its body"),
      },
      {
        seqKind: "error",
        label: vscode.l10n.t("Error"),
        detail: vscode.l10n.t("a skeleton for an error-injection sequence: you write its body"),
      },
      {
        seqKind: "nested",
        // the SAME words as the Kind row of the panel (`SEQUENCE_KIND_OPTIONS`
        // in inspector-view.ts): the two said different things about one choice.
        // The other kinds differ only by the panel's gloss ("Directed (you write
        // the body)"), which this list says in its detail line.
        label: vscode.l10n.t("Nested (starts other sequences)"),
        detail: vscode.l10n.t("a sequence of this agent's sequences, started in order"),
      },
    ];
  }

  /**
   * What a kind needs besides its name: the field an `incrementing` sequence
   * steps, the steps of a `nested` one. Asked here, once, for "Add sequence…"
   * and for a kind change in the panel. `undefined` = the user cancelled or the
   * agent has nothing to offer (said in a warning); `{}` = nothing needed.
   */
  private async askSequenceExtra(
    agent: QuvmAgent,
    name: string,
    kind: ops.SequenceKind
  ): Promise<{ field?: string; steps?: string[] } | undefined> {
    if (kind === "incrementing") {
      const fields = ops.incrementableFields(agent);
      if (!fields.length) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t(
            "QuickUVM Architect: agent {0} has no field an incrementing sequence can step — it needs a plain, randomizable input port with no enum and no constraint.",
            agent.name ?? ""
          )
        );
        return undefined;
      }
      const field =
        fields.length === 1
          ? fields[0]
          : await askPick(fields, {
              title: vscode.l10n.t("Sequence {0}: the field it steps", name),
            });
      return field ? { field } : undefined;
    }
    if (kind === "nested") {
      const candidates = ops.nestableSteps(agent, name);
      if (!candidates.length) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t(
            "QuickUVM Architect: a nested sequence starts other sequences of agent {0}, and it has none yet — add a plain sequence first.",
            agent.name ?? ""
          )
        );
        return undefined;
      }
      const picked = await askPick(
        candidates.map((c) => ({ label: c, picked: true })),
        {
          canPickMany: true,
          title: vscode.l10n.t("Sequence {0}: the sequences it starts, in this order", name),
          placeHolder: vscode.l10n.t(
            "to repeat or reorder: use the Steps list in Properties afterwards"
          ),
        }
      );
      const steps = picked?.map((p) => p.label) ?? [];
      return steps.length ? { steps } : undefined;
    }
    return {};
  }

  /**
   * The agent's sequence library (`agents[].sequences`). One entry point for the
   * editor's gestures, like `editCoverage`: `add` (name, kind, what the kind
   * needs, the item count), `remove` (confirmed, with the cascade spelled out)
   * and `set` (one field; a kind change asks for what the new kind needs).
   * Every refusal of the mutations is shown, never written.
   */
  async editSequence(
    op: string,
    args: { agent?: string; name?: string; field?: string; value?: string },
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const agentName = args.agent ?? "";
    if (!cfg.configUri || !agentName) {
      return;
    }
    const agent = (cfg.current.agents ?? []).find((a) => a.name === agentName);
    if (!agent) {
      return;
    }
    const name = args.name ?? "";
    try {
      switch (op) {
        case "add": {
          // the namespace is checked against the LIVE text (unsaved edits count)
          const text = await cfg.readText();
          const taken = this.librarySequenceNames(cfg);
          const newName = await askInput({
            title: vscode.l10n.t("New sequence of agent {0}", agentName),
            value: Actions.uniqueName(`${agentName}_burst`, taken),
            // (the classes that the fields of the blocks bring are names too)
            validateInput: (v) => ops.withBlocks(this.blocksOf(cfg), () => ops.sequenceNameBlocker(text, v)) ?? undefined,
          });
          if (!newName) {
            return;
          }
          const kindPick = await askPick(this.sequenceKindItems(), {
            title: vscode.l10n.t("Sequence {0}: kind", newName),
          });
          if (!kindPick) {
            return;
          }
          const extra = await this.askSequenceExtra(agent, newName, kindPick.seqKind);
          if (!extra) {
            return;
          }
          let count: number | undefined;
          if (kindPick.seqKind !== "nested") {
            const raw = await askInput({
              title: vscode.l10n.t("Sequence {0}: number of items", newName),
              value: "100",
              validateInput: (v) =>
                /^[1-9]\d*$/.test(v.trim()) ? undefined : vscode.l10n.t("an integer >= 1"),
            });
            if (raw === undefined) {
              return;
            }
            count = Number(raw.trim());
          }
          const spec: ops.SequenceSpec = { name: newName, kind: kindPick.seqKind, count, ...extra };
          if (await cfg.apply((t) => ops.addAgentSequence(t, agentName, spec))) {
            this.log.appendLine(`[actions] editSequence add ${agentName}.${newName} (${spec.kind})`);
          }
          return;
        }
        case "addStep": {
          // docs/09 — one more step at the end; the same sequence may be started again
          const current = sequencesOf(agent).find((s) => s.name === name);
          const picked = await askPick(ops.nestableSteps(agent, name), {
            title: vscode.l10n.t("Sequence {0}: the next one it starts", name),
          });
          if (!current || !picked) {
            return;
          }
          const steps = [...(Array.isArray(current.steps) ? current.steps : []), picked];
          if (await cfg.apply((t) => ops.setAgentSequenceField(t, agentName, name, "steps", steps))) {
            this.log.appendLine(`[actions] editSequence ${agentName}.${name}.steps + ${picked}`);
          }
          return;
        }
        case "remove": {
          if (!name) {
            return;
          }
          const cascade = ops.sequenceCascade(await cfg.readText(), agentName, name);
          if (!cascade) {
            void vscode.window.showWarningMessage(
              vscode.l10n.t(
                "QuickUVM Architect: the sequence {0} was not found in the sequences of agent {1} — if they are an alias of a shared list, edit that list in the text.",
                name,
                agentName
              )
            );
            return;
          }
          const lines: string[] = [];
          if (cascade.nestedRemoved.length) {
            lines.push(
              vscode.l10n.t(
                "Nested sequences left without a step, removed too: {0}.",
                cascade.nestedRemoved.join(", ")
              )
            );
          }
          if (cascade.nestedEdited.length) {
            lines.push(
              vscode.l10n.t("Nested sequences that lose a step: {0}.", cascade.nestedEdited.join(", "))
            );
          }
          if (cascade.vseqsRemoved.length) {
            lines.push(
              vscode.l10n.t(
                "Virtual sequences left without a step, removed too: {0}.",
                cascade.vseqsRemoved.join(", ")
              )
            );
          }
          if (cascade.vseqsEdited.length) {
            lines.push(
              vscode.l10n.t("Virtual sequences that lose a step: {0}.", cascade.vseqsEdited.join(", "))
            );
          }
          const tests = [...new Set([...cascade.tests, ...cascade.vseqTests])];
          if (tests.length) {
            lines.push(
              vscode.l10n.t(
                "Tests that go back to the default sequence: {0}.",
                tests.join(", ")
              )
            );
          }
          const mutate = (t: string): string => ops.removeAgentSequence(t, agentName, name);
          const go = await this.confirmMutation(cfg, mutate, {
            message: vscode.l10n.t("Remove the sequence {0} of agent {1}?", name, agentName),
            detail: lines.length ? lines.join("\n") : undefined,
            verb: vscode.l10n.t("Remove"),
            title: vscode.l10n.t("Remove the sequence {0}", name),
          });
          if (go && (await cfg.apply(mutate))) {
            this.log.appendLine(`[actions] editSequence remove ${agentName}.${name}`);
          }
          return;
        }
        case "set": {
          const fields: ops.SequenceField[] = ["kind", "count", "field", "steps"];
          if (!name || !fields.includes(args.field as ops.SequenceField)) {
            return;
          }
          const f = args.field as ops.SequenceField;
          const raw = (args.value ?? "").trim();
          let value: string | number | string[] | undefined = raw === "" ? undefined : raw;
          let extra: { field?: string; steps?: string[] } = {};
          if (f === "count" && raw !== "") {
            if (!/^[1-9]\d*$/.test(raw)) {
              return; // the control already says so; never write a count of 0
            }
            value = Number(raw);
          } else if (f === "steps") {
            // `a, b, a` — one line, order and repeats as typed
            value = raw.split(/[\s,]+/).filter(Boolean);
          } else if (f === "kind") {
            const current = sequencesOf(agent).find((s) => s.name === name);
            const kind = (raw || "random") as ops.SequenceKind;
            if (kind !== (current?.kind ?? "random")) {
              const asked = await this.askSequenceExtra(agent, name, kind);
              if (!asked) {
                return;
              }
              extra = asked;
            }
          }
          if (await cfg.apply((t) => ops.setAgentSequenceField(t, agentName, name, f, value, extra))) {
            this.log.appendLine(
              `[actions] editSequence ${agentName}.${name}.${f} = ${raw || "(default)"}`
            );
          }
          return;
        }
        default:
          return;
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * The library sequence a test runs (`tests[].sequence`): `value` is
   * `<agent>.<sequence>` (neither name can hold a dot) or "" for the agent's
   * default sequence; `count` overrides the sequence's item count for this test.
   * Selecting a sequence drops the test's `vseq` — QuickUVM takes one or the other.
   */
  async editTestSequence(
    test: string,
    field: "sequence" | "sequence.count",
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !test) {
      return;
    }
    const cur = (cfg.current.tests ?? []).find((t) => t.name === test)?.sequence;
    let sel: ops.TestSequenceSel | undefined;
    if (field === "sequence") {
      const dot = raw.indexOf(".");
      if (raw !== "" && dot <= 0) {
        return;
      }
      sel = raw === "" ? undefined : { agent: raw.slice(0, dot), name: raw.slice(dot + 1) };
      // the count override belongs to the sequence it was set for
    } else {
      if (!cur?.agent || !cur.name) {
        return;
      }
      const t = raw.trim();
      if (t !== "" && !/^[1-9]\d*$/.test(t)) {
        return;
      }
      sel = { agent: cur.agent, name: cur.name, ...(t === "" ? {} : { count: Number(t) }) };
    }
    try {
      const composedChild = await this.isComposedChild(cfg.configUri);
      if (await cfg.apply((t) => ops.setTestSequence(t, test, sel, { composedChild }))) {
        this.log.appendLine(`[actions] editTest ${test}.${field} = ${raw || "(default)"}`);
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Edits the bench identity (`layout`, `kind`, `top_name`, `auto_vseq_mode`,
   * `auto_virtual_sequences`) or a `project:` metadata field.
   *
   * `layout` and `kind` are GUARDED: each has hard prerequisites in QuickUVM
   * (subenvs need packaged, C3 instances need flat, a VIP drops every bench-layer
   * section), so a blocked switch is reported instead of written — `benchid.ts`
   * computes the reasons, and the panel already disables the option.
   */
  async editBench(
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    const projectFields: ops.ProjectField[] = [
      "name",
      "author",
      "year",
      "uvm_version",
      "version",
    ];
    if (field.startsWith("project.")) {
      const pf = field.slice("project.".length) as ops.ProjectField;
      if (!projectFields.includes(pf)) {
        return;
      }
      const value = raw === "" ? undefined : pf === "year" ? Number(raw) : raw;
      if (pf === "year" && raw !== "" && !Number.isInteger(value)) {
        return;
      }
      try {
        if (await cfg.apply((t) => ops.setProjectField(t, pf, value))) {
          this.log.appendLine(`[actions] editBench project.${pf} = ${raw || "(reset)"}`);
        }
      } catch (e) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
        );
      }
      return;
    }
    const fields: ops.BenchField[] = [
      "layout",
      "kind",
      "top_name",
      "auto_vseq_mode",
      "auto_virtual_sequences",
    ];
    if (!fields.includes(field as ops.BenchField)) {
      return;
    }
    const f = field as ops.BenchField;
    const blockers =
      f === "layout"
        ? layoutBlockers(cfg.current, raw as "flat" | "packaged")
        : f === "kind"
          ? kindBlockers(cfg.current, raw as "bench" | "vip" | "selftest")
          : [];
    if (blockers.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", blockers.join(" · "))
      );
      return;
    }
    const value = f === "auto_virtual_sequences" ? raw === "true" : raw;
    try {
      if (await cfg.apply((t) => ops.setBenchField(t, f, value))) {
        this.log.appendLine(`[actions] editBench ${field} = ${raw}`);
      }
    } catch (e) {
      // e.g. a top name on a VIP — refused rather than written
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Enables RAL mode: creates the `register_model:` block (docs/07 P2). Its three
   * required fields are asked for up front — QuickUVM refuses a partial block, and
   * the RAL package itself is user-provided input the extension cannot infer.
   * `bus_agent` is offered over the INITIATOR agents only (a responder cannot carry
   * register traffic), which is also QuickUVM's own rule.
   */
  async addRegisterModel(cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    const initiators = busAgentCandidates(cfg.current);
    if (!initiators.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: a register model needs an agent that drives the bus (active, an initiator, not replicated) — create one first."
        )
      );
      return;
    }
    const pkg = await askInput({
      title: vscode.l10n.t("Register model: RAL package"),
      prompt: vscode.l10n.t(
        "the external RAL package (user-provided input — QuickUVM consumes it, it does not generate it)"
      ),
      value: `${cfg.current.project?.name ?? cfg.current.dut?.name ?? "dut"}_ral_pkg`,
      validateInput: (v) => (isSvName(v) ? undefined : vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")),
    });
    if (!pkg) {
      return;
    }
    const block = await askInput({
      title: vscode.l10n.t("Register model: uvm_reg_block class"),
      prompt: vscode.l10n.t("the register block class inside that package"),
      value: `${cfg.current.project?.name ?? cfg.current.dut?.name ?? "dut"}_reg_block`,
      validateInput: (v) => (isSvName(v) ? undefined : vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")),
    });
    if (!block) {
      return;
    }
    const busAgent =
      initiators.length === 1
        ? initiators[0]
        : await askPick(initiators, {
            title: vscode.l10n.t("Register model: bus agent"),
            placeHolder: vscode.l10n.t("the initiator whose driver the adapter talks through"),
          });
    if (!busAgent) {
      return;
    }
    if (
      await cfg.apply((t) =>
        ops.addRegisterModel(t, { package: pkg, block, bus_agent: busAgent })
      )
    ) {
      this.log.appendLine(`[actions] addRegisterModel ${pkg}.${block} via ${busAgent}`);
    }
  }

  /** Leaves RAL mode: deletes the whole `register_model:` block, after confirming —
   *  it also drops the generated adapter/reg-test files and their env wiring. */
  async removeRegisterModel(cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri || !cfg.current.register_model) {
      return;
    }
    const mutate = (t: string): string => ops.removeRegisterModel(t);
    const go = await this.confirmMutation(cfg, mutate, {
      message: vscode.l10n.t(
        "Remove the register model? The generated adapter, the CSR tests and their env wiring go with it."
      ),
      verb: vscode.l10n.t("Remove"),
      title: vscode.l10n.t("Remove the register model"),
    });
    if (!go) {
      return;
    }
    if (await cfg.apply(mutate)) {
      this.log.appendLine("[actions] removeRegisterModel");
    }
  }

  /** Edits one `register_model:` field from the settings panel; empty ⇒ default.
   *  `csr_tests` arrives as a comma-separated list (the multiselect's value). */
  async editRegisterModel(
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    const fields: ops.RegisterModelField[] = [
      "package",
      "block",
      "map",
      "bus_agent",
      "adapter",
      "use_predictor",
      "reg_test",
      "csr_tests",
      "coverage",
      "backdoor_root",
      "reg_test_door",
      "frontdoor",
    ];
    if (!fields.includes(field as ops.RegisterModelField)) {
      return;
    }
    const f = field as ops.RegisterModelField;
    let value: string | boolean | string[] | undefined;
    if (f === "csr_tests") {
      value = raw ? raw.split(",").filter(Boolean) : [];
    } else if (f === "use_predictor" || f === "reg_test" || f === "coverage") {
      value = raw === "true";
    } else {
      value = raw === "" ? undefined : raw;
    }
    try {
      if (await cfg.apply((t) => ops.setRegisterModelField(t, f, value))) {
        this.log.appendLine(`[actions] editRegisterModel ${field} = ${raw || "(reset)"}`);
      }
    } catch (e) {
      // the required fields refuse to be emptied rather than corrupting the block
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /** Adds/removes the `regress:` block (its presence generates the `Makefile`).
   *  Removing it also strips every `tests[].seeds` — QuickUVM rejects seeds without
   *  a regress block, so the op cascades and the user is told. */
  async toggleRegress(on: boolean, cfg: TbEditTarget = this.config): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    if (on) {
      if (await cfg.apply((t) => ops.addRegress(t))) {
        this.log.appendLine("[actions] addRegress");
      }
      return;
    }
    const seeded = (cfg.current.tests ?? []).filter(
      (t) => (t as { seeds?: number }).seeds !== undefined
    ).length;
    const mutate = (t: string): string => ops.removeRegress(t);
    if (seeded > 0) {
      const go = await this.confirmMutation(cfg, mutate, {
        message: vscode.l10n.t(
          "Remove the regression block? {0} test(s) set `seeds`, which QuickUVM refuses without it — those seed counts are removed too.",
          seeded
        ),
        verb: vscode.l10n.t("Remove"),
        title: vscode.l10n.t("Remove the regression block"),
      });
      if (!go) {
        return;
      }
    }
    if (await cfg.apply(mutate)) {
      this.log.appendLine(`[actions] removeRegress (+${seeded} seeds)`);
    }
  }

  /** Edits one `regress:` field from the settings panel; empty ⇒ default. */
  async editRegress(
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return;
    }
    const fields: ops.RegressField[] = ["simulator", "filelist", "seeds", "coverage"];
    if (!fields.includes(field as ops.RegressField)) {
      return;
    }
    const f = field as ops.RegressField;
    let value: string | number | boolean | undefined;
    if (raw === "") {
      value = undefined;
    } else if (f === "seeds") {
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) {
        return;
      }
      value = n;
    } else if (f === "coverage") {
      value = raw === "true";
    } else {
      value = raw;
    }
    if (await cfg.apply((t) => ops.setRegressField(t, f, value))) {
      this.log.appendLine(`[actions] editRegress ${field} = ${raw || "(reset)"}`);
    }
  }

  /**
   * Edits a field of an agent (docs/07 line 3, P1) — the inspector's property rows.
   * Empty ⇒ resets to the QuickUVM default (`setAgentField` deletes the key and
   * cascades the deletions the validators demand). `active` deliberately does NOT
   * pass through here: it keeps `setAgentActive`, shared with the connection wiring.
   */
  async editAgent(
    name: string,
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !name) {
      return;
    }
    if (field === "block") {
      await this.editAgentBlock([name], raw, cfg);
      return;
    }
    // a passive agent may have the reset of a block another bench composes
    const composedChild =
      field === "active" && raw === "false" ? await this.isComposedChild(cfg.configUri) : false;
    const op = this.agentFieldOp(field, raw, composedChild);
    if (op && (await cfg.apply((t) => op(t, name)))) {
      this.log.appendLine(`[actions] editAgent ${name}.${field} = ${raw || "(reset)"}`);
    }
  }

  /** The text mutation behind an agent field edit, by agent name — ONE rule for
   *  the single edit and the multi-selection edit (docs/08 R9); null = refused
   *  (an unknown field, a value the field cannot take). */
  private agentFieldOp(
    field: string,
    raw: string,
    composedChild = false
  ): ((text: string, name: string) => string) | null {
    if (field === "active") {
      // one path for `active` (the H1 wiring uses it too) — raw is "true"/"false"
      return (t, name) => ops.setAgentActive(t, name, raw === "true", { composedChild });
    }
    // derived from AGENT_DEFAULTS, not listed here: a hand-written copy silently
    // dropped `emit_when` for a whole release (see AGENT_FIELDS)
    if (!ops.AGENT_FIELDS.includes(field as ops.AgentField)) {
      return null;
    }
    const f = field as ops.AgentField;
    let value: string | number | boolean | undefined;
    if (raw === "") {
      value = undefined;
    } else if (f === "replicas") {
      // replica count: integer >= 1 (the input has min=1)
      const n = Number(raw);
      if (!Number.isInteger(n) || n < 1) {
        return null;
      }
      value = n;
    } else if (f === "proactive") {
      value = raw === "true";
    } else {
      value = raw;
    }
    return (t, name) => ops.setAgentField(t, name, f, value);
  }

  /**
   * docs/08 R9 — one field on SEVERAL agents (the inspector's multi-selection
   * editor): the same mutation as `editAgent`, folded over the names into ONE
   * text change, so the gesture is one WorkspaceEdit and one undo step. Only the
   * bulk-safe fields (`MULTI_FIELDS`), and only agents the config still has that
   * are not VIP references — the same exclusions as the panel that sent this.
   */
  async editAgents(
    names: string[],
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !(MULTI_FIELDS.agent as readonly string[]).includes(field)) {
      return;
    }
    const composedChild =
      field === "active" && raw === "false" ? await this.isComposedChild(cfg.configUri) : false;
    const op = this.agentFieldOp(field, raw, composedChild);
    const known = new Set(
      (cfg.current.agents ?? []).filter((a) => !a.from_vip).map((a) => a.name)
    );
    const targets = [...new Set(names)].filter((n) => known.has(n));
    if (!op || !targets.length) {
      return;
    }
    if (await cfg.apply((t) => targets.reduce((acc, n) => op(acc, n), t))) {
      this.log.appendLine(
        `[actions] editAgents ${targets.join(",")} .${field} = ${raw || "(reset)"}`
      );
    }
  }

  /**
   * Edits a field of a scoreboard (slice 2). The value comes from the inspector
   * (inline editing), empty => resets to default (match=in_order, field deleted
   * — see `setScoreboardField`). `max_latency` is converted to a number.
   */
  async editScoreboard(
    name: string,
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !name) {
      return;
    }
    const op = this.scoreboardFieldOp(field, raw);
    if (!op) {
      return;
    }
    try {
      if (await cfg.apply((t) => op(t, name))) {
        this.log.appendLine(`[actions] editScoreboard ${name}.${field} = ${raw || "(reset)"}`);
      }
    } catch (e) {
      // e.g. a window on a two-stream scoreboard — refused rather than written
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /** The text mutation behind a scoreboard field edit, by scoreboard name — one
   *  rule for the single and the multi-selection edit (docs/08 R9); null =
   *  refused (an unknown field, a number the field cannot take). */
  private scoreboardFieldOp(
    field: string,
    raw: string
  ): ((text: string, name: string) => string) | null {
    const fields: ops.ScoreboardField[] = [
      "source",
      "monitor",
      "match",
      "match_key",
      "max_latency",
      "window.boundary",
      "window.length",
      "reference_model.language",
    ];
    if (!fields.includes(field as ops.ScoreboardField)) {
      return null;
    }
    const f = field as ops.ScoreboardField;
    let value: string | number | undefined;
    if (raw === "") {
      value = undefined;
    } else if (f === "max_latency" || f === "window.length") {
      // cycles / samples per window: an integer, >= 1 for a window (>= 0 for latency)
      const n = Number(raw);
      // both >= 1: quick-uvm refuses `max_latency: 0` ("must be >= 1 cycle")
      if (!Number.isInteger(n) || n < 1) {
        return null;
      }
      value = n;
    } else {
      value = raw;
    }
    return (t, name) => ops.setScoreboardField(t, name, f, value);
  }

  /**
   * docs/08 R9 — one field on SEVERAL scoreboards, as ONE text change (one
   * WorkspaceEdit, one undo step). Only the bulk-safe fields (`MULTI_FIELDS`),
   * and only names the config has exactly once: `setScoreboardField` edits the
   * FIRST scoreboard of a name, so a duplicate would be edited twice and its
   * twin never.
   */
  async editScoreboards(
    names: string[],
    field: string,
    raw: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (
      !cfg.configUri ||
      !(MULTI_FIELDS.scoreboard as readonly string[]).includes(field)
    ) {
      return;
    }
    const op = this.scoreboardFieldOp(field, raw);
    const all = (cfg.current.analysis?.scoreboards ?? []).map((s) => s.name);
    const targets = [...new Set(names)].filter(
      (n) => all.filter((x) => x === n).length === 1
    );
    if (!op || !targets.length) {
      return;
    }
    try {
      if (await cfg.apply((t) => targets.reduce((acc, n) => op(acc, n), t))) {
        this.log.appendLine(
          `[actions] editScoreboards ${targets.join(",")} .${field} = ${raw || "(reset)"}`
        );
      }
    } catch (e) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", (e as Error).message)
      );
    }
  }

  /**
   * Whitebox probe (K2, slice 3) from a net selected in the schematic view:
   * the XMR path (relative to the DUT instance) and the width come from the MODEL through
   * `proposeProbe` (src/probe.ts, pure and tested); the name is confirmed by the
   * user. The refusals (subsystem bench, unpacked array, interface,
   * port already mapped on an agent) also come from there, with the reason displayed as such.
   */
  async createProbe(viewId: string | undefined, net: string): Promise<void> {
    if (!this.config.configUri) {
      return this.warnNoConfig();
    }
    const model = this.getModel();
    if (!model || !viewId || !net) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: select a net in the schematic view first."
        )
      );
      return;
    }
    const check = proposeProbe(model, this.config.current, viewId, net);
    if (!check.ok) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", check.reason)
      );
      return;
    }
    const p = check.proposal;

    // a block another bench composes: its own bench takes the probe, and the
    // composition is refused from then on (quick-uvm 1.10.0 to 1.13.0) — asked first
    if (!ops.composesProbes() && (await this.isComposedChild())) {
      const go = vscode.l10n.t("Create the probe");
      const answer = await vscode.window.showWarningMessage(
        vscode.l10n.t("Another bench composes this block, and quick-uvm refuses a composition whose block has probes."),
        {
          modal: true,
          detail: vscode.l10n.t(
            "The probe works in this block's own bench. To keep both, put the probes in a separate configuration of the block."
          ),
        },
        go
      );
      if (answer !== go) {
        return;
      }
    }

    // The width: derived from the model when possible. When NOT (all endpoints go
    // through select/concat), we ask for it explicitly — left as default, QuickUVM makes
    // a 1-bit probe and silently TRUNCATES a wide signal.
    let width = p.width ?? undefined;
    if (width === undefined) {
      const raw = await askInput({
        title: vscode.l10n.t("Probe width (bits)"),
        value: "1",
        prompt: vscode.l10n.t(
          "the model cannot derive this net's width (its endpoints all go through select/concat) — left unset, QuickUVM would make it 1 bit and truncate"
        ),
        validateInput: (v) =>
          /^[1-9]\d*$/.test(v)
            ? undefined
            : vscode.l10n.t("a positive integer"),
      });
      if (!raw) {
        return;
      }
      width = Number(raw);
    }

    const taken = new Set(p.taken);
    const name = await askInput({
      title: vscode.l10n.t("Probe name"),
      value: Actions.uniqueName(p.name, taken),
      prompt: vscode.l10n.t("XMR path, relative to the DUT instance: {0}", p.path),
      validateInput: (v) =>
        !isSvName(v)
          ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
          : taken.has(v)
            ? vscode.l10n.t(
                "the name collides with another probe, an agent port/interface, the clock or the reset"
              )
            : this.nameTaken(this.config, (c) => ({ ...c, probes: [...(c.probes ?? []), { name: v }] })),
    });
    if (!name) {
      return;
    }

    // Probe kind: observe-only, functional coverage (`<dut>_probe_monitor` in the
    // env, in every layout since quick-uvm 1.10.0), or real-valued. `real` is
    // SVA-only (no coverage, schema §1.8), so the three are mutually exclusive.
    const NO = vscode.l10n.t("$(eye) Observe only");
    const YES = vscode.l10n.t("$(graph) Also collect functional coverage");
    const REAL = vscode.l10n.t("$(pulse) Real-valued (SVA-only, no coverage)");
    const kind = await askPick([NO, YES, REAL], {
      title: vscode.l10n.t("Probe: functional coverage"),
    });
    if (!kind) {
      return;
    }
    const coverage = kind === YES;
    const real = kind === REAL;

    // Multi-clock benches: a probe must name the sampling domain (schema §1.8 —
    // this is what lifted the old >1-domain refusal). Single-clock => undefined,
    // so the key is omitted and the common path stays byte-identical.
    let clock: string | undefined;
    const clockDomains = Actions.clockDomainNames(this.config.current);
    if (clockDomains.length > 1) {
      const pick = await askPick(clockDomains, {
        title: vscode.l10n.t("Probe: sampling clock domain"),
      });
      if (!pick) {
        return;
      }
      clock = pick;
    }

    const w = width;
    if (
      await this.config.apply((t) =>
        ops.addProbe(t, { name, path: p.path, width: w, coverage, real, clock })
      )
    ) {
      this.log.appendLine(
        `[actions] createProbe ${name} -> ${p.path} (${w}b${coverage ? ", coverage" : ""}${real ? ", real" : ""}${clock ? `, @${clock}` : ""})`
      );
    }
  }

  /** Is the config referenced as `subenvs[].config` by another? */
  private async isComposedChild(
    uri: vscode.Uri | undefined = this.config.configUri
  ): Promise<boolean> {
    return uri ? this.config.referencedByAnotherConfig(uri) : false;
  }

  /** The probes of a block's configuration that is already there, for which quick-uvm
   *  refuses to compose it ([] = none, no such file, or a quick-uvm that carries them). */
  private async probesRefused(uri: vscode.Uri): Promise<string[]> {
    return ops.composesProbes() ? [] : this.probesOf(uri);
  }

  /** the probes a configuration file declares ([] = none, or no such file) */
  private async probesOf(uri: vscode.Uri): Promise<string[]> {
    const cfg = await this.configAt(uri);
    return cfg ? ops.probeNames(cfg) : [];
  }

  /** another configuration, as it is now in its editor or on disk */
  private async configAt(uri: vscode.Uri): Promise<QuvmConfig | null> {
    try {
      return ops.blockConfig((await vscode.workspace.openTextDocument(uri)).getText());
    } catch {
      return null;
    }
  }

  private refuseProbedBlock(file: string, probes: string[]): void {
    void vscode.window.showErrorMessage(
      vscode.l10n.t(
        "QuickUVM Architect: {0} has probes ({1}), and quick-uvm refuses a composition whose block has probes. Keep the probes in a separate configuration of the block, and compose one without them.",
        file,
        probes.join(", ")
      )
    );
  }

  /**
   * Derives the inter-block H1 connections from the nets of the subsystem's
   * schematic view and writes them into `connections` (slice 3, "derived composition").
   * Only for the current subsystem (config with `subenvs`, dut = the view's module).
   * The DESTINATION blocks must have a PASSIVE agent (`active: false`) — a
   * quick-uvm constraint; it is WARNED (the child configs are not edited silently,
   * as they are separate files owned by the user).
   */
  async wireConnections(viewId: string | undefined): Promise<void> {
    if (!this.config.configUri) {
      return this.warnNoConfig();
    }
    const model = this.getModel();
    const r = this.resolve(viewId);
    if (!model || !r) {
      return;
    }
    const cfg = this.config.current;
    if (cfg.dut?.name !== r.inst.module) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: open the schematic of the subsystem DUT to wire its connections."
        )
      );
      return;
    }
    const subenvs = cfg.subenvs ?? [];
    if (!subenvs.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: compose blocks as subenvs first (Create subenv)."
        )
      );
      return;
    }
    // child-rel -> subenv name, excluding the ambiguous names: the pure core
    // subenvMapping (compose.ts, tested) — invariant #3 of the composition
    const mapping = subenvMapping(
      model,
      r.inst.path,
      subenvs.map((s) => s.name)
    );
    const derived = deriveConnections(model, r.inst.path, mapping.subenvOf);
    if (mapping.ambiguous.length) {
      derived.warnings.push(
        `ambiguous subenv names, not wired: ${mapping.ambiguous.join(", ")}`
      );
    }
    if (derived.connections.length === 0) {
      const msg = derived.warnings.length
        ? derived.warnings.join("; ")
        : vscode.l10n.t("no inter-block connections found among the composed blocks.");
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", msg)
      );
      return;
    }
    await this.applyWirePlan(subenvs, derived, vscode.l10n.t("Wire connections from design"));
  }

  /**
   * Writes a connection plan — "Wire connections from design" and docs/08 R11's
   * hand-drawn connection share it: `connections` on the top + the destination
   * blocks' agents set passive in their files, one atomic WorkspaceEdit,
   * previewed / confirmed per `previewEdits` (R19) when more than one file changes.
   */
  private async applyWirePlan(
    subenvs: NonNullable<QuvmConfig["subenvs"]>,
    derived: ComposeResult,
    title: string
  ): Promise<void> {
    // ATOMIC edit (a single undo) on MULTIPLE files: `connections` on the top +
    // the DESTINATION block's agent set passive in each child config (an input
    // port driven by a wire cannot also be driven by its own agent — quick-uvm
    // refuses otherwise). The child configs are separate files; we edit them
    // explicitly (not through ConfigService.apply, which touches only the active config).
    // The host only READS the files; the new texts come from planWireEdits
    // (compose.ts, pure, tested — including the folding on a shared file, #4).
    const topUri = this.config.configUri;
    if (!topUri) {
      return;
    }
    const dir = vscode.Uri.joinPath(topUri, "..");
    const fullRange = (d: vscode.TextDocument): vscode.Range =>
      new vscode.Range(d.positionAt(0), d.positionAt(d.getText().length));

    const topDoc = await vscode.workspace.openTextDocument(topUri);
    const topOld = topDoc.getText();
    const children = new Map<string, { key: string; text: string }>();
    const childDocs = new Map<string, vscode.TextDocument>();
    for (const sink of derived.sinks) {
      const config = subenvs.find((s) => s.name === sink)?.config;
      if (!config || children.has(config)) {
        continue;
      }
      const childUri = vscode.Uri.joinPath(dir, config);
      try {
        const doc = await vscode.workspace.openTextDocument(childUri);
        children.set(config, { key: childUri.toString(), text: doc.getText() });
        childDocs.set(childUri.toString(), doc);
      } catch {
        // missing/unreadable file: the planner puts it under `manual`
      }
    }
    // a mutation may refuse (a `connections:` list shared through an anchor):
    // the callers are `void`, so a throw here was an unhandled rejection the
    // user never saw
    let plan: ReturnType<typeof planWireEdits>;
    try {
      plan = planWireEdits(topOld, subenvs, derived, children);
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: {0}", String(e instanceof Error ? e.message : e))
      );
      return;
    }
    const { passivated, manual } = plan;
    const unreset = plan.idleResets.map((p) =>
      p.why === "passive"
        ? vscode.l10n.t(
            'The DUT of block "{0}" is never reset: its reset "{1}" is a port of agent "{2}", which is passive, and no connection feeds it. Remove the port from the agent in the block\'s configuration (the testbench top then generates the reset, unless `external: false` is written there), or connect {0}.{1}.',
            p.block,
            p.port,
            p.agent
          )
        : vscode.l10n.t(
            'The DUT of block "{0}" is never reset: agent "{2}" has its reset "{1}" under `outputs`, the pins the bench only samples. Remove the port from the agent in the block\'s configuration (the testbench top then generates the reset), or move it to `inputs`.',
            p.block,
            p.port,
            p.agent
          )
    );

    // docs/08 R19: the effect lands in files the user is not looking at (the
    // children's agents go passive) — previewed / confirmed per `previewEdits`
    // when more than one file changes; a top-only wiring stays immediate
    const changes: FileChange[] = [
      { label: path.basename(topUri.fsPath), oldText: topOld, newText: plan.topText },
    ];
    for (const [key, text] of plan.childTexts) {
      const doc = childDocs.get(key);
      if (doc) {
        changes.push({ label: path.basename(doc.uri.fsPath), oldText: doc.getText(), newText: text });
      }
    }
    const notes: string[] = [];
    if (passivated.length) {
      notes.push(vscode.l10n.t("agents set passive: {0}", passivated.join(", ")));
    }
    if (manual.length) {
      notes.push(vscode.l10n.t("configure and passivate the agent for: {0}", manual.join(", ")));
    }
    notes.push(...unreset, ...derived.warnings);
    const go = await confirmGesture(this.preview, {
      kind: "multi-file",
      message: vscode.l10n.t(
        "Wire {0} connection(s) into {1}?",
        derived.connections.length,
        path.basename(topUri.fsPath)
      ),
      detail: notes.join("\n") || undefined,
      verb: vscode.l10n.t("Wire"),
      title,
      changes,
    });
    if (!go) {
      return;
    }
    // the plan was computed on the texts the preview showed: a file edited
    // meanwhile would get a whole-document replace of stale content
    const stale =
      topDoc.getText() !== topOld ||
      [...children.values()].some((c) => childDocs.get(c.key)?.getText() !== c.text);
    if (stale) {
      this.warnStalePreview();
      return;
    }

    const edit = new vscode.WorkspaceEdit();
    // the plan's texts are LF; each file keeps its own line ends (`withLineEnds`)
    const topNew = withLineEnds(topOld, plan.topText, docLineEnd(topDoc));
    if (topNew !== topOld) {
      edit.replace(topUri, fullRange(topDoc), topNew);
    }
    for (const [key, text] of plan.childTexts) {
      const doc = childDocs.get(key);
      if (doc) {
        edit.replace(doc.uri, fullRange(doc), withLineEnds(doc.getText(), text, docLineEnd(doc)));
      }
    }

    if (!(await vscode.workspace.applyEdit(edit))) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: could not write the connections.")
      );
      return;
    }
    await this.config.refresh(); // synchronous: `current` immediately reflects the new YAML

    const parts = [
      vscode.l10n.t("{0} connection(s) wired", derived.connections.length),
    ];
    if (passivated.length) {
      parts.push(
        vscode.l10n.t("agents set passive: {0}", passivated.join(", "))
      );
    }
    if (manual.length) {
      // the child's skeleton has no agent yet (createSubenv does not create one) or
      // the config is missing: the user configures the agent and makes it passive
      parts.push(
        vscode.l10n.t(
          "configure and passivate the agent for: {0}",
          manual.join(", ")
        )
      );
    }
    parts.push(...unreset, ...derived.warnings);
    const said = `QuickUVM Architect: ${parts.join(" — ")}`;
    void (unreset.length
      ? vscode.window.showWarningMessage(said)
      : vscode.window.showInformationMessage(said));
    this.log.appendLine(
      `[actions] ${title}: ${derived.connections.length} conn, ` +
        `${passivated.length} passivated, ${manual.length} manual` +
        (derived.warnings.length ? `, ${derived.warnings.length} warnings` : "")
    );
  }

  /**
   * docs/08 R22 — one `connections` entry removed (the matrix editor's cell
   * toggled off). Only the top configuration changes: the destination block's
   * agents were set passive when the connection was made, and stay so — whether
   * that block should drive its port again is the user's call, not a side
   * effect of removing a wire (another connection may still drive it).
   */
  async removeConnection(
    from: string,
    to: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri || !from || !to) {
      return;
    }
    if (await cfg.apply((t) => ops.removeConnection(t, from, to))) {
      this.log.appendLine(`[actions] removeConnection ${from} -> ${to}`);
    }
  }

  /** docs/08 R11 — ONE connection drawn by hand between two composed blocks
   *  (the temporary wire from a block's output to another's input, or the
   *  reverse): the checks are the pure `singleConnection`, the write the same
   *  multi-file plan as "Wire connections from design" */
  async addConnection(from: string, to: string): Promise<void> {
    if (!this.config.configUri) {
      return this.warnNoConfig();
    }
    const cfg = this.config.current;
    const subenvs = cfg.subenvs ?? [];
    if (!subenvs.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: compose blocks as subenvs first (Create subenv).")
      );
      return;
    }
    const r = singleConnection(from, to, cfg, this.config.childConfigs);
    if ("error" in r) {
      void vscode.window.showWarningMessage(vscode.l10n.t("QuickUVM Architect: {0}", r.error));
      return;
    }
    await this.applyWirePlan(subenvs, r, vscode.l10n.t("Connect {0} → {1}", from, to));
  }

  /**
   * "Compose into parent bench" (slice 3): from a BLOCK's view, composes the block
   * + its block SIBLINGS into the immediate PARENT bench. It reduces to `createSubenv`
   * targeting the parent (recursive ensureDut + skeleton + subenvs). A subsystem requires
   * ≥2 subenvs (quick-uvm), so all the parent's block children are composed;
   * the user confirms the list in createSubenv's QuickPick.
   */
  async composeIntoParent(viewId: string | undefined): Promise<void> {
    const model = this.getModel();
    if (!model || !viewId) {
      return;
    }
    const pc = parentComposition(model, viewId);
    if (!pc) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: this is a top-level module — it has no parent bench."
        )
      );
      return;
    }
    if (pc.childRels.length < 2) {
      // quick-uvm constraint: a subsystem composes >=2 subenvs
      const parentModule =
        model.instances.find((i) => i.path === pc.parentPath)?.module ?? "?";
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          'QuickUVM Architect: the parent bench "{0}" has only {1} composable block(s) — a subsystem needs at least 2 subenvs.',
          parentModule,
          pc.childRels.length
        )
      );
      return;
    }
    // the block the gesture is about: known before the parent's configuration is
    // created and made the active one
    const own = model.instances.find((i) => i.path === viewId)?.module;
    if (own && this.config.configUri) {
      const file = `${own}.quickuvm.yaml`;
      const probes = await this.probesRefused(vscode.Uri.joinPath(this.config.configUri, "..", file));
      if (probes.length) {
        this.refuseProbedBlock(file, probes);
        return;
      }
    }
    // delegates to createSubenv, TARGETING the parent (ensureDut + skeleton + subenvs);
    // the user confirms the list of children in createSubenv's QuickPick
    await this.createSubenv(pc.parentPath, pc.childRels);
  }

  /**
   * Drill into the composed block (docs/05): opens the config file `configRel`
   * (the path from `subenvs[].config`, carried by the drill) with the DEFAULT editor of
   * `*.quickuvm.yaml` — i.e. the per-file TB diagram (slice 4). The path comes from
   * the block actually clicked, so duplicate names open distinct files.
   * The resolution mimics quick-uvm (pathlib): an ABSOLUTE path is taken as-is,
   * only the relative one is bound to the current config's directory. It works on
   * any TbEditTarget: the active config (panel) or the open document
   * (the per-file editor — H1 nesting across levels).
   */
  async openSubenvConfig(
    configRel: string,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const uri = cfg.configUri;
    if (!uri || !configRel) {
      return;
    }
    // absolute path: do NOT append it as relative (Uri.joinPath would produce a
    // broken path — `/c:/proj/C:/abs/x.yaml`; quick-uvm accepts it as-is)
    const child = path.isAbsolute(configRel)
      ? vscode.Uri.file(configRel)
      : vscode.Uri.joinPath(uri, "..", configRel);
    try {
      // the default editor of *.quickuvm.yaml is QuvmConfigEditor (slice 4)
      await vscode.commands.executeCommand("vscode.open", child);
    } catch {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('QuickUVM Architect: cannot open "{0}".', configRel)
      );
    }
  }

  private warnNoConfig(): void {
    void vscode.window.showWarningMessage(
      vscode.l10n.t('QuickUVM Architect: no configuration exists yet — use "Set as DUT".')
    );
  }

  private warnNoAgents(): void {
    void vscode.window.showWarningMessage(
      vscode.l10n.t("QuickUVM Architect: the active configuration has no agents yet.")
    );
  }

  /**
   * Active config with dut == the view's module — the subenvs' requirement (docs/03).
   * Without any config: the Set as DUT flow (checkDut). Active config on a DIFFERENT
   * dut: the recursive flow directly from the gesture — an explicit offer of a config
   * dedicated to the block, then Set as DUT on it; no dead button.
   */
  private async ensureDutForView(inst: Instance): Promise<boolean> {
    const dut = this.config.current.dut?.name;
    if (dut === inst.module) {
      return true;
    }
    if (!dut) {
      return this.checkDut(inst);
    }
    const create = vscode.l10n.t(
      "Create {0}.quickuvm.yaml and set its DUT",
      inst.module
    );
    const pick = await vscode.window.showInformationMessage(
      vscode.l10n.t(
        'Agents and subenvs for "{0}" belong to its own config, but the active config targets "{1}".',
        inst.module,
        dut
      ),
      create
    );
    if (pick !== create) {
      return false;
    }
    if (!(await this.config.createConfigFor(inst.module))) {
      return false;
    }
    // the new config is active and without a dut: the standard flow, without the
    // overwrite question (activeDut is now undefined)
    await this.setDut(inst.path);
    return this.config.current.dut?.name === inst.module;
  }

  // ------------------------------------------------------- ignorePorts

  async ignorePorts(pinIds: string[], ignore: boolean): Promise<void> {
    const names = pinIds.map((id) => id.replace(/^<port>\./, ""));
    if (names.length === 0) {
      return;
    }
    if (ignore) {
      const nets = benchNets(this.config.current);
      const kept = names.filter((n) => nets.has(n));
      if (kept.length) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t("QuickUVM Architect: {0} is not waived — the bench drives it as a clock or a reset, and quick-uvm waives only data ports.", kept.join(", "))
        );
      }
    }
    await this.config.apply((t) =>
      ignore ? ops.ignorePorts(t, names) : ops.unignorePorts(t, names)
    );
  }

  /**
   * The command "Ignore the selected ports", which the palette offers whatever is
   * selected: only the ports of the DUT, in the DUT's own view, are waived — not the
   * pins of another module, nor the name of a block or of an agent.
   */
  async ignoreSelection(viewId: string | undefined, ids: string[]): Promise<void> {
    const inst = this.getModel()?.instances.find((i) => i.path === viewId);
    const known = new Set((this.getModel()?.modules[inst?.module ?? ""]?.ports ?? []).map((p) => p.name));
    const own = ids.filter((id) => id.startsWith("<port>.") && known.has(id.slice("<port>.".length)));
    if (!inst || own.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: select ports of the DUT first — its pins in the symbol view, or its ports in the schematic view."
        )
      );
      return;
    }
    if (await this.checkDut(inst)) {
      await this.ignorePorts(own, true);
    }
  }

  async fixPortWidth(agent: string, port: string, width: number): Promise<void> {
    await this.config.apply((t) => ops.setAgentPortWidth(t, agent, port, width));
  }

  /**
   * The repair of the `agent-name-shared` finding — the badge's fix on the
   * agents' boxes and the Problems quick-fix are this one gesture: the agent
   * gets `<agent>_if` / `<agent>_seq_item` for the interface / sequence item
   * it shares with another agent. (`apply` shows a refusal itself.) The message
   * says what the next generation over an EXISTING output folder does — a
   * bench generated before the name was shared, since quick-uvm refuses the
   * shared one: the files of the shared name stay the other agent's and keep
   * whatever was typed in their marked sections, the renamed agent's files are
   * new, and an untouched marked section follows the configuration while an
   * edited one is kept (QuickUVM#139).
   */
  async giveAgentOwnNames(agent: string, cfg: TbEditTarget = this.config): Promise<void> {
    if (!agent) {
      return;
    }
    if (await cfg.apply((t) => ops.giveAgentOwnNames(t, agent))) {
      this.log.appendLine(`[actions] giveAgentOwnNames: ${agent}`);
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          'QuickUVM Architect: "{0}" has an interface and a sequence item of its own now. If the bench was already generated, review it after the next generation: the new files of "{0}" start with empty marked sections, the files of the name it shared stay the other agent\'s, with the code typed into them, and a DUT connection edited by hand in tb_top is kept as it was.',
          agent
        )
      );
    }
  }

  // ------------------------------------------------------------ intern

  /** The agent actions require a DUT that is set and matches the current view. */
  private async checkDut(inst: Instance): Promise<boolean> {
    const dut = this.config.current.dut?.name;
    if (!dut) {
      const pick = await vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: no DUT is configured yet."),
        vscode.l10n.t("Set this module as DUT")
      );
      if (pick) {
        await this.setDut(inst.path);
        return Boolean(this.config.current.dut?.name);
      }
      return false;
    }
    if (dut !== inst.module) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: the configured DUT is \"{0}\", but the current view shows \"{1}\". Open the DUT view or change the DUT.",
          dut,
          inst.module
        )
      );
      return false;
    }
    return true;
  }

  /** a preset name (docs/08 R12 proposals) is used when it is a free, valid
   *  identifier; otherwise the input box asks, prefilled with the suggestion */
  private async agentName(
    preset: string | undefined,
    suggestion: string
  ): Promise<string | undefined> {
    const cfg = this.config.current;
    // the agent's name also names its interface and package in tb_top and the
    // config DB: scoreboards, subenvs and probes share that namespace, and an SV
    // keyword compiles nowhere — any hit goes through the input box instead
    const taken = new Set<string | undefined>([
      ...(cfg.agents ?? []).map((a) => a.name),
      ...(cfg.analysis?.scoreboards ?? []).map((s) => s.name),
      ...(cfg.subenvs ?? []).map((s) => s.name),
      ...(cfg.probes ?? []).map((p) => p.name),
    ]);
    if (
      preset &&
      isSvName(preset) &&
      !taken.has(preset)
    ) {
      return preset;
    }
    return this.askAgentName(preset ?? suggestion);
  }

  // ------------------------------------------ designer assistance (R12)

  /**
   * docs/08 R12 — applies the proposals the user CHECKED in the canvas strip,
   * in order, each through the host flow a palette button would run (its
   * questions included: an unpacked array still asks, a taken name still asks).
   * The `materialize` item writes the `analysis:` block from the RESOLVED
   * inferred set — the whole set, the unchecked members absent (docs/07).
   */
  async applyProposals(
    viewId: string | undefined,
    items: ProposalApply[],
    resolved: ResolvedConfig | null,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    const str = (a: Record<string, unknown>, k: string): string =>
      typeof a[k] === "string" ? (a[k] as string) : "";
    for (const it of items) {
      const args = it.args ?? {};
      const target = typeof args.viewId === "string" ? args.viewId : viewId;
      switch (it.kind) {
        case "agent-iface":
          await this.createAgentFromIface(target, str(args, "port"), str(args, "name") || undefined);
          break;
        case "agent-group":
          await this.createAgentFromPins(
            target,
            Array.isArray(args.pins) ? (args.pins as string[]) : [],
            str(args, "name") || undefined
          );
          break;
        case "connections":
          await this.wireConnections(target);
          break;
        case "materialize":
          await this.materializeInferred(it.accept ?? [], resolved, cfg);
          break;
      }
    }
  }

  /**
   * Writes `analysis:` with the inferred components the user kept (docs/07's
   * sharp edges): the generator leaves implicit mode, so what is not kept is no
   * longer generated. The set comes from `quick-uvm resolve`, never re-derived.
   */
  async materializeInferred(
    accept: string[],
    resolved: ResolvedConfig | null,
    cfg: TbEditTarget = this.config
  ): Promise<void> {
    if (!cfg.configUri) {
      return this.warnNoConfig();
    }
    if (!inferredComponents(resolved, cfg.current).length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: nothing is inferred on this bench — there is nothing to write.")
      );
      return;
    }
    const keep = new Set(accept);
    const scoreboards = (resolved?.analysis.scoreboards ?? [])
      .filter((sb) => sb.origin === "inferred" && keep.has(`ghost:sb:${sb.name}`))
      .map((sb) => ({ name: sb.name, source: sb.source, monitor: sb.monitor, match: sb.match }));
    const coverage = (resolved?.analysis.coverage ?? [])
      .filter((c) => c.origin === "inferred" && keep.has(`ghost:cov:${c.agent}`))
      .map((c) => c.agent);
    // the resolved set describes the file on DISK; an agent renamed in the live
    // config would leave a dangling endpoint — refuse, instead of writing it
    const live = new Set((cfg.current.agents ?? []).map((a) => a.name));
    const stale = [...new Set(
      [...scoreboards.flatMap((sb) => [sb.source, sb.monitor]), ...coverage].filter(
        (a): a is string => Boolean(a) && !live.has(a)
      )
    )];
    if (stale.length) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: the inferred components reference agents the configuration no longer has ({0}) — save the file and let quick-uvm resolve it again.",
          stale.join(", ")
        )
      );
      return;
    }
    if (await cfg.apply((t) => ops.materializeAnalysis(t, { scoreboards, coverage }))) {
      this.log.appendLine(
        `[actions] materializeInferred: ${scoreboards.length} scoreboard(s), ${coverage.length} coverage`
      );
      void vscode.window.showInformationMessage(
        vscode.l10n.t(
          "QuickUVM Architect: analysis declared — {0} scoreboard(s) and {1} coverage collector(s) written; the unchecked inferred components will no longer be generated.",
          scoreboards.length,
          coverage.length
        )
      );
    }
  }

  // ------------------------------------------------ in-place rename (R14)

  /**
   * docs/08 R14 — renames an agent, a scoreboard or a subenv in place, with the
   * cascade of `renameAgent` / `renameSubenv` (yamlops). The name must be a
   * SystemVerilog identifier, not a keyword, and free across the names that share
   * the generated namespace (agents, scoreboards, subenvs, probes). The references
   * a PARENT bench holds (`<subenv>.<agent>`) live in another file: a composed
   * config gets a warning, not a silent partial rename.
   */
  async renameComponent(
    kind: string,
    name: string,
    newName: string,
    cfg: TbEditTarget = this.config,
    /** the diagram node id — a scoreboard is addressed by ORDINAL (`sb:x#2`) */
    id?: string,
    /** called once the edit is known to be possible, before it is made: the routes the
     *  layout keeps of a deleted block of the new name go (`LayoutStore.nameTaken`);
     *  what it returns puts them back */
    taking?: (kind: string, name: string, live: ReadonlySet<string>) => () => void
  ): Promise<void> {
    if (!cfg.configUri || !name) {
      return;
    }
    const nn = newName.trim();
    if (nn === name) {
      return;
    }
    if (!isSvName(nn)) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: \"{0}\" is not a valid SystemVerilog identifier.", nn)
      );
      return;
    }
    const c = cfg.current;
    const taken = new Set<string | undefined>([
      ...(c.agents ?? []).map((a) => a.name),
      ...(c.analysis?.scoreboards ?? []).map((s) => s.name),
      ...(c.subenvs ?? []).map((s) => s.name),
      ...(c.probes ?? []).map((p) => p.name),
    ]);
    if (taken.has(nn)) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t("QuickUVM Architect: the name \"{0}\" is already used in the configuration.", nn)
      );
      return;
    }
    let refs = 0;
    let what: string;
    let mutate: (t: string) => string;
    const pre = `${name}.`;
    // the values the tests and the regression's runs give to its configuration fields
    const its = addressesOf(c, name, this.blocksOf(cfg));
    const values = knobUses(c).filter((u) => its(u.address)).length;
    const blocks = this.blocksOf(cfg);
    switch (kind) {
      case "agent": {
        if ((c.agents ?? []).find((a) => a.name === name)?.from_vip) {
          // a VIP reference is resolved by its entry name against the manifest
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: \"{0}\" is a VIP reference — its name is the manifest's; rename it in the VIP.",
              name
            )
          );
          return;
        }
        const endpoint = (v: string | undefined): boolean => v === name || Boolean(v?.startsWith(pre));
        refs =
          (c.analysis?.coverage ?? []).filter((e) => coveredAgent(e) === name).length +
          (c.analysis?.scoreboards ?? []).filter((s) => endpoint(s.source) || endpoint(s.monitor)).length +
          (c.virtual_sequences ?? []).reduce(
            (n, v) => n + (v.body ?? []).filter((st) => st.agent === name).length,
            0
          ) +
          (c.tests ?? []).filter(
            (t) => (t as { sequence?: { agent?: string } }).sequence?.agent === name
          ).length +
          (c.connections ?? []).filter((x) => x.from?.startsWith(pre) || x.to?.startsWith(pre)).length +
          (c.register_model?.bus_agent === name ? 1 : 0) +
          values;
        what = vscode.l10n.t("agent");
        mutate = (t) => ops.renameAgent(t, name, nn, { blocks });
        break;
      }
      case "scoreboard": {
        // the entry the user clicked, by ordinal: duplicates draw as `sb:x#2`
        const index = id ? scoreboardNodeIds(c).findIndex((n) => n?.id === id) : -1;
        what = vscode.l10n.t("scoreboard");
        mutate = (t) =>
          index >= 0 ? ops.renameScoreboardAt(t, index, nn) : ops.renameScoreboard(t, name, nn);
        break;
      }
      case "subenv": {
        refs =
          (c.connections ?? []).filter((x) => x.from?.startsWith(pre) || x.to?.startsWith(pre)).length +
          (c.analysis?.scoreboards ?? []).filter(
            (s) => s.source?.startsWith(pre) || s.monitor?.startsWith(pre)
          ).length +
          values;
        what = vscode.l10n.t("subenv");
        mutate = (t) => ops.renameSubenv(t, name, nn, { blocks });
        break;
      }
      default:
        return;
    }
    let back: (() => void) | undefined;
    try {
      const text = await cfg.readText();
      if (mutate(text) !== text) {
        back = taking?.(kind, nn, new Set(scoreboardNodeIds(c).flatMap((n) => (n ? [n.id] : []))));
      }
      if (await cfg.apply(mutate)) {
        back = undefined;
        this.log.appendLine(`[actions] rename ${kind} ${name} -> ${nn} (${refs} references)`);
        const note = refsNote(refs);
        void vscode.window.showInformationMessage(
          vscode.l10n.t("QuickUVM Architect: {0} \"{1}\" renamed to \"{2}\"{3}.", what, name, nn, note)
        );
        if (kind !== "scoreboard" && (await this.isComposedChild(cfg.configUri))) {
          this.warnParentAddresses(name);
        }
      }
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t("QuickUVM Architect: rename failed: {0}", String(e instanceof Error ? e.message : e))
      );
    } finally {
      back?.(); // nothing was renamed
    }
  }

  private async askAgentName(suggestion: string): Promise<string | undefined> {
    const existing = new Set(
      (this.config.current.agents ?? []).map((a) => a.name)
    );
    return askInput({
      title: vscode.l10n.t("Agent name"),
      value: suggestion,
      prompt: vscode.l10n.t(
        "SystemVerilog identifier; prefixes the generated files"
      ),
      validateInput: (v) =>
        !isSvName(v)
          ? vscode.l10n.t("not a SystemVerilog identifier, or a reserved word")
          : existing.has(v)
            ? vscode.l10n.t("an agent with this name already exists")
            : this.nameTaken(this.config, (c) => ({ ...c, agents: [...(c.agents ?? []), { name: v }] })),
    });
  }

  /** the reason a new name is refused in its box: `edit` adds what is being named */
  private nameTaken(cfg: TbEditTarget, edit: (c: QuvmConfig) => QuvmConfig): string | undefined {
    const bad = newNameProblem(cfg.current, edit(cfg.current), this.blocksOf(cfg));
    return bad ? nameTakenMessage({ ...bad }) : undefined;
  }

}

/** `g_ch[0..2].u_ch` -> the member paths; an id without a fold stays as-is. */
function expandFold(rel: string): string[] {
  const m = /\[(\d+)\.\.(\d+)\]/.exec(rel);
  if (!m) {
    return [rel];
  }
  const out: string[] = [];
  for (let i = Number(m[1]); i <= Number(m[2]); i++) {
    out.push(rel.replace(m[0], `[${i}]`));
  }
  return out;
}

/** Agent name suggestion from the common prefix of the selected pins. */
export function suggestName(pinNames: string[]): string {
  const names = pinNames.map((n) => n.replace(/^<port>\./, ""));
  if (names.length === 1) {
    return names[0];
  }
  const first = names[0] ?? "agent";
  let prefix = first;
  for (const n of names) {
    while (prefix && !n.startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
    }
  }
  prefix = prefix.replace(/_+$/, "");
  return isSvName(prefix) ? prefix : "agent1";
}
