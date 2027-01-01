// The quick-uvm status decorations (docs/05, phase 4) — a PURE MODULE, shared by
// the host (config.ts: findings -> semantic decorations) and the webview (main.ts:
// decorations -> the current view's ids). Tested in test:status, without DOM and
// without vscode. The decoration messages are ENGLISH: the webview is monolingual in
// the MVP (D19) — the localized diagnostics stay on the YAML file (config.ts).

import type { Finding } from "./configcheck";
import { coverpointWhy, type CoverpointProblem } from "./coverage";
import { knobsNeedWhy, knobWhy, type KnobProblem } from "./knobs";
import { nameWhyText, type NameProblem } from "./membernames";
import { clockHalfWhy, idleResetWhy, lateDriveWhy } from "./quickuvm";
import { agentBlockWhy, BUS_AGENT_WHY, deadCoverageWhy, dutClockWhy, enumWhy, idleBlockResetWhy, PASSIVE_RESPONDER, scoreboardPortWhy } from "./refusals";
import type { AgentBlockProblem, BusAgentWhy, DutClockProblem, EnumProblem, ScoreboardPortProblem } from "./refusals";
import type { StatusDeco, StatusFix, StatusSeverity } from "./protocol";

/**
 * Translates the structured findings of the model<->YAML validation (checkConfig)
 * into SEMANTIC decorations for the diagram: port/agent/env targets, not text
 * spans. Port-level -> both the port (the RTL pin) and the owning agent (the
 * TB block); `port-orphan` does NOT target the port (it disappeared from the model —
 * there is no pin to decorate), only the agent.
 */
export function decosFromFindings(
  findings: Finding[],
  /** docs/08 R3 (D19) — an override for the message text: the host passes its
   *  localized `findingMessage` for the tree tooltips; the webview keeps English */
  message?: (f: Finding) => string
): StatusDeco[] {
  const out: StatusDeco[] = [];
  for (const f of findings) {
    const text = (fallback: string): string => message?.(f) ?? fallback;
    const port = String(f.params.port ?? "");
    const agent = String(f.params.agent ?? "");
    switch (f.kind) {
      case "dut-missing":
        out.push({
          scope: "env",
          severity: f.severity,
          message: text(`DUT module "${String(f.params.module)}" does not exist in the current design`),
        });
        break;
      case "port-claimed": {
        const msg = text(`port "${port}" is already claimed by agent "${agent}"`);
        out.push({ scope: "port", port, severity: f.severity, message: msg });
        out.push({ scope: "agent", agent, severity: f.severity, message: msg });
        break;
      }
      case "port-orphan":
        // the port no longer exists in the model — there is no pin to decorate; only
        // the agent that claims it (graceful invalidation, docs/03)
        if (agent) {
          out.push({
            scope: "agent",
            agent,
            severity: f.severity,
            message: text(`port "${port}" no longer exists in the DUT`),
          });
        }
        break;
      case "width-mismatch": {
        const msg = text(`port "${port}": width ${String(f.params.declared)} in YAML, ${String(f.params.expected)} in the design`);
        // docs/08 R3 — the repair the YAML quick-fix offers, reachable from the diagram
        // (none where the port's own `type:` has another size: the type is corrected first)
        const fixes: StatusFix[] = f.params.type ? [] : [
          {
            label: `Set width of "${port}" to ${String(f.params.expected)}`,
            action: "editAgentPort",
            args: { agent, port, field: "width", value: String(f.params.expected) },
          },
        ];
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes });
        if (agent) {
          out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes });
        }
        break;
      }
      case "ignored-and-mapped":
        out.push({
          scope: "port",
          port,
          severity: f.severity,
          message: text(`port "${port}" is both ignored and mapped to agent "${agent}"`),
          fixes: [
            {
              label: `Stop ignoring "${port}"`,
              action: "unignorePort",
              args: { pins: [port] },
            },
          ],
        });
        break;
      case "sb-unknown-agent": {
        // docs/08 R3 — the box exists, its input points at nobody: a broken stub on
        // the diagram, and the repair is to retarget it (the scoreboard editor in
        // the Properties panel) or to delete it; the host confirms the deletion
        const sb = String(f.params.sb ?? "sbd");
        // a by-name deletion can only target a NAMED entry: `removeScoreboard`
        // matches `name:`, so on an unnamed one it deleted nothing — or, with a
        // named `sbd` elsewhere, the WRONG one (the merge review). Unnamed: the
        // repair is the editor in the Properties panel, no delete offered.
        const named = Number(f.params.named ?? 1) === 1;
        const key = typeof f.params.node === "string" ? f.params.node : undefined;
        out.push({
          scope: "scoreboard",
          name: sb,
          ...(key ? { key } : {}),
          severity: f.severity,
          message: text(`scoreboard "${sb}": ${String(f.params.field)} names agent "${agent}", which does not exist`),
          fixes: named
            ? [
                {
                  label: `Delete scoreboard "${sb}"`,
                  action: "deleteComponent",
                  args: { kind: "scoreboard", name: sb },
                },
              ]
            : [],
        });
        break;
      }
      case "latency-needs-monitor": {
        const sb = String(f.params.sb ?? "sbd");
        const key = typeof f.params.node === "string" ? f.params.node : undefined;
        out.push({
          scope: "scoreboard",
          name: sb,
          ...(key ? { key } : {}),
          severity: f.severity,
          message: text(`scoreboard "${sb}": max_latency needs a monitor — with one stream there is no latency to measure, and quick-uvm refuses it`),
          // by name: an unnamed or duplicate-named entry has no by-name repair
          fixes: Number(f.params.named) === 1
            ? [
                {
                  label: `Remove the latency bound of "${sb}"`,
                  action: "editScoreboard",
                  args: { name: sb, field: "max_latency", value: "" },
                },
              ]
            : [],
        });
        break;
      }
      case "items-unread": {
        const test = String(f.params.test);
        const by = f.params.by === "sequence" ? "it runs a library sequence" : "its virtual sequence runs library sequences only";
        out.push({
          scope: "env",
          tests: [test],
          severity: f.severity,
          message: text(
            `test "${test}": num_items counts the default sequences, and the test starts none (${by}) — quick-uvm refuses ${f.params.composed ? "this block as a bench of its own" : "it"}`
          ),
          // in a composed block the count may be the one the parent's bench sends
          // (no test of the block starts a default sequence): moved, not removed
          fixes: f.params.composed
            ? []
            : [
                {
                  label: `Remove num_items from "${test}"`,
                  action: "editTest",
                  args: { name: test, field: "num_items", value: "" },
                },
              ],
        });
        break;
      }
      case "port-refused": {
        const key = String(f.params.key);
        const field = key === "not-random" ? "constraint" : key === "reset-held" ? String(f.params.by) : key;
        const why =
          key === "dut-clock"
            ? "it is also the DUT's clock port, which the testbench top would connect twice: the bench does not elaborate"
            : key === "reset-held"
              ? `the agent drives this active-low reset, and \`${field}: false\` keeps it at 0: the DUT never leaves reset`
          : key === "name"
            ? "the generated interface has that name already"
            : key === "open_drain"
              ? "open_drain is only for an inout"
              : key === "not-random"
                ? "it has a constraint and is not randomized"
              : key === "pullup"
                ? "an input is driven at all times, a pullup has no use"
                : key === "constraint"
                  ? `its constraint names the sampled line: constrain ${port}_o or ${port}_oe`
                  : `an inout has no \`${key}\`: the line can read z or x`;
        const msg = text(`port "${port}" of agent "${agent}": ${why}${key === "dut-clock" || key === "reset-held" ? "" : " — quick-uvm refuses the configuration"}`);
        // the port editor's own reset; a name and a hand-written struct have none
        const fixes: StatusFix[] =
          agent && key !== "name" && key !== "struct" && key !== "dut-clock" && field !== "rand_mode"
            ? [{ label: `Remove ${field} from "${port}"`, action: "editAgentPort", args: { agent, port, field, value: "" } }]
            : [];
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes });
        if (agent) {
          out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes });
        }
        break;
      }
      case "name-taken": {
        const p = { ...f.params, at: [] } as unknown as NameProblem;
        const msg = text(nameWhyText(p));
        const say = { severity: f.severity, message: msg, fixes: [] };
        const starts = p.why === "started" && p.by ? { tests: [p.by] } : p.owner === "test" ? { tests: [p.name] } : {};
        if (p.owner === "port") {
          out.push({ scope: "port", port: p.name, ...say });
        }
        if (p.owner === "scoreboard") {
          const key = String(f.params.node ?? "");
          out.push({ scope: "scoreboard", name: p.name, ...(key ? { key } : {}), ...say });
        } else if (p.owner === "subenv") {
          out.push({ scope: "subenv", name: p.name, ...say });
        } else if (p.owner === "agent" || p.agent) {
          out.push({ scope: "agent", agent: p.agent ?? p.name, ...starts, ...say });
        } else {
          out.push({ scope: "env", ...starts, ...say });
        }
        break;
      }
      case "knobs-version":
        out.push({
          scope: "env",
          severity: f.severity,
          message: text(knobsNeedWhy(f.params.version === undefined ? null : String(f.params.version))),
          fixes: [],
        });
        break;
      case "knob-refused": {
        const p = f.params as unknown as KnobProblem;
        const say = { severity: f.severity, message: text(knobWhy(p)), fixes: [] };
        if (p.test !== undefined) {
          out.push({ scope: "env", tests: [p.test], ...say });
        } else if (p.why === "word") {
          out.push(p.by === "block" ? { scope: "subenv", name: String(p.name), ...say } : { scope: "agent", agent: String(p.name), ...say });
        } else if (p.container && p.container !== "env" && p.container !== "test") {
          out.push({ scope: "agent", agent: p.container, ...say });
        } else {
          out.push({ scope: "env", ...say });
        }
        break;
      }
      case "clock-late": {
        const p = { ...f.params, finer: f.params.finer ? String(f.params.finer) : null } as unknown as Parameters<typeof lateDriveWhy>[0];
        const say = { severity: f.severity, message: text(`clock "${String(f.params.clock)}": ${lateDriveWhy(p)}`), fixes: [] };
        out.push({ scope: "agent", agent, ...say }, { scope: "env", ...say });
        break;
      }
      case "coverage-dead": {
        const say = { severity: f.severity, message: text(deadCoverageWhy({ why: String(f.params.why), name: String(f.params.name) })), fixes: [] };
        out.push(f.params.why === "vip" ? { scope: "coverage", agent, ...say } : { scope: "env", ...say });
        break;
      }
      case "clock-period": {
        const p = { unit: String(f.params.unit), finer: f.params.finer ? String(f.params.finer) : null, shared: Boolean(f.params.shared) };
        out.push({
          scope: "env",
          severity: f.severity,
          message: text(`clock "${String(f.params.clock)}": ${clockHalfWhy(p)}`),
          fixes: [],
        });
        break;
      }
      case "dut-clock-unlisted": {
        const msg = text(
          `dut.clock is "${port}", which is not one of the clock domains (${String(f.params.listed)}) — quick-uvm refuses it`
        );
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes: [] });
        out.push({ scope: "env", severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "clock-no-port": {
        const to = f.params.repair ? String(f.params.repair) : "";
        const msg = text(
          f.params.list
            ? `clock domain "${port}" is connected to the DUT port of its name, and "${f.params.dut}" has no such port — the bench does not elaborate with the real DUT (rename the domain, or remove it)`
            : `the clock is connected to port "${port}", and "${f.params.dut}" has no such port — the bench does not elaborate with the real DUT`
        );
        const fixes: StatusFix[] = to
          ? [{ label: `Connect the clock to "${to}" (dut.clock)`, action: "editClock", args: { op: "port", value: to } }]
          : [];
        out.push({ scope: "env", severity: f.severity, message: msg, fixes });
        break;
      }
      case "coverpoint-refused":
        out.push({
          scope: "coverage",
          agent,
          severity: f.severity,
          message: text(
            `coverpoint "${String(f.params.field)}": ${coverpointWhy(String(f.params.field), f.params as unknown as CoverpointProblem)}`
          ),
          fixes: [],
        });
        break;
      case "waived-bench-net": {
        const msg = text(
          `port "${port}" is waived, and it is a ${String(f.params.net)} of the bench — quick-uvm refuses it`
        );
        const fixes: StatusFix[] = [
          { label: `Stop ignoring "${port}"`, action: "unignorePort", args: { pins: [port] } },
        ];
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes });
        out.push({ scope: "env", severity: f.severity, message: msg, fixes });
        break;
      }
      case "type-width": {
        const msg = text(
          `port "${port}": its type \`${String(f.params.type)}\` is ${String(f.params.bits)} bit(s) and its width is ${String(f.params.width)} — correct one of them (quick-uvm 1.13.0 refuses it; an older one loses bits between the pins and the field)`
        );
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes: [] });
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "port-direction": {
        const msg = text(
          `port "${port}": ${String(f.params.side)} in the YAML, ${String(f.params.dir)} in the design`
        );
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes: [] });
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "bus-agent": {
        const why = String(f.params.why) as BusAgentWhy;
        const msg = text(`the register model's bus agent "${agent}": ${BUS_AGENT_WHY[why]}`);
        out.push(
          why === "unknown"
            ? { scope: "env", severity: f.severity, message: msg, fixes: [] }
            : { scope: "agent", agent, severity: f.severity, message: msg, fixes: [] }
        );
        break;
      }
      case "passive-responder":
        out.push({
          scope: "agent",
          agent,
          severity: f.severity,
          message: text(`agent "${agent}": ${PASSIVE_RESPONDER} — quick-uvm refuses it`),
          fixes: [
            {
              label: `Make "${agent}" active`,
              action: "editAgent",
              args: { name: agent, field: "active", value: "true" },
            },
          ],
        });
        break;
      case "clock-source": {
        const clock = String(f.params.clock);
        out.push({
          scope: "env",
          severity: f.severity,
          message: text(
            `the DUT cannot be the source of the clock "${clock}": ${dutClockWhy(f.params as unknown as DutClockProblem)}`
          ),
          fixes: [
            {
              label: `Let the testbench drive "${clock}"`,
              action: "editClock",
              args: { op: "set", name: clock, field: "source", value: "tb" },
            },
          ],
        });
        break;
      }
      case "enum-refused":
      case "constraint-suspect": {
        const msg = text(
          f.kind === "enum-refused"
            ? `the enumeration of port "${port}": ${enumWhy(f.params as unknown as EnumProblem)} — quick-uvm refuses it`
            : f.params.why === "bracket"
              ? `the constraint of port "${port}" has a "${String(f.params.what)}" with no partner — the generated bench would not compile`
              : `the constraint of port "${port}" names "${String(f.params.what)}", which is nothing this configuration knows — is it a slip?`
        );
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes: [] });
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "scoreboard-port": {
        const key = typeof f.params.node === "string" ? f.params.node : undefined;
        const sb = String(f.params.sb);
        out.push({
          scope: "scoreboard",
          name: sb,
          ...(key ? { key } : {}),
          severity: f.severity,
          message: text(`scoreboard "${sb}": ${scoreboardPortWhy(f.params as unknown as ScoreboardPortProblem)}`),
          fixes: [],
        });
        break;
      }
      case "cov-unknown-agent":
        out.push({
          scope: "coverage",
          agent,
          severity: f.severity,
          message: text(`coverage names agent "${agent}", which does not exist`),
          fixes: [
            {
              label: `Delete coverage for "${agent}"`,
              action: "deleteComponent",
              args: { kind: "coverage", name: agent },
            },
          ],
        });
        break;
      case "sequence-unusable": {
        // on the agent's box when the agent exists (its Sequences section and
        // its Role are where the repair is), else on the Env
        const what = String(f.params.what);
        const owner = String(f.params.owner ?? "");
        const seq = String(f.params.sequence ?? "");
        const why = String(f.params.why);
        const reason =
          why === "unknown-agent"
            ? "the agent does not exist"
            : why === "unknown-sequence"
              ? "the agent has no sequence of that name"
              : why === "passive"
                ? "a passive agent builds no sequencer"
                : why === "responder"
                  ? "a responder's sequencer is owned by its responder sequence"
                  : why === "multi-instance"
                    ? "a replicated or multi-instance agent runs its default sequence on every instance"
                    : why === "nested-count"
                      ? "a nested sequence runs its steps once and has no item count — set it on its steps"
                    : why === "count-on-nested"
                      ? "a nested sequence has no item count to override"
                      : why === "field"
                        ? `it steps "${String(f.params.detail ?? "")}", which cannot be stepped`
                        : why === "step"
                          ? `its step "${String(f.params.detail ?? "")}" is not a plain sequence of the agent`
                          : "a nested sequence needs at least one step";
        const msg = text(
          what === "test"
            ? `test "${owner}" runs sequence "${seq}" of agent "${agent}": ${reason}`
            : what === "vseq"
              ? `virtual sequence "${owner}" starts "${seq}" on agent "${agent}": ${reason}`
              : `sequence "${owner}": ${reason}`
        );
        // a test goes back to the default sequence with the gesture of its row
        // (a count on a nested sequence: only the count is wrong, only it goes)
        const fixes: StatusFix[] =
          why === "nested-count"
            ? [
                {
                  label: `Drop the item count of "${owner}"`,
                  action: "editSequence",
                  args: { op: "set", agent, name: owner, field: "count", value: "" },
                },
              ]
            : what !== "test"
            ? []
            : why === "count-on-nested"
              ? [
                  {
                    label: `Drop the item count of "${owner}"`,
                    action: "editTest",
                    args: { name: owner, field: "sequence.count", value: "" },
                  },
                ]
              : [
                  {
                    label: `Run the default sequence in "${owner}"`,
                    action: "editTest",
                    args: { name: owner, field: "sequence", value: "" },
                  },
                ];
        const about = what === "test" && owner ? { tests: [owner] } : {};
        out.push(
          why === "unknown-agent" || !agent
            ? { scope: "env", ...about, severity: f.severity, message: msg, fixes }
            : { scope: "agent", agent, ...about, severity: f.severity, message: msg, fixes }
        );
        break;
      }
      case "enum-clash": {
        // on the later port's pin and on BOTH agents' boxes: either side can be
        // the one renamed, so there is no one-click repair
        const otherAgent = String(f.params.otherAgent ?? "");
        const tail = f.params.composed
          ? " — composed into its parent bench each agent has its own package and this compiles; as a bench of its own, quick-uvm refuses this configuration"
          : " — both are generated into one package, where a value name can exist once: quick-uvm refuses the configuration";
        const msg = text(
          `the enum of port "${port}" declares ${String(f.params.values)}, and so does the enum of port "${String(f.params.otherPort)}"${otherAgent && otherAgent !== agent ? ` of agent "${otherAgent}"` : ""}${tail}`
        );
        if (port) {
          out.push({ scope: "port", port, severity: f.severity, message: msg, fixes: [] });
        }
        const boxes = [...new Set([agent, otherAgent].filter(Boolean))];
        for (const box of boxes) {
          out.push({ scope: "agent", agent: box, severity: f.severity, message: msg, fixes: [] });
        }
        if (!boxes.length) {
          out.push({ scope: "env", severity: f.severity, message: msg, fixes: [] });
        }
        break;
      }
      case "agent-name-shared": {
        // on both agents' boxes; the repair renames the shared names of the
        // agent in `repair` (the later one, or the earlier where the later's own
        // names are taken) and is not offered where neither can be (`blocked`)
        const other = String(f.params.otherAgent ?? "");
        const what =
          f.params.field === "interface" ? "interface" : f.params.field === "name" ? "name" : "sequence item";
        const repair = typeof f.params.repair === "string" ? f.params.repair : "";
        const msg = text(
          f.params.field === "name"
            ? `agents "${other}" and "${agent}" have names that differ only by letter case — their generated files would be one set where the file system ignores case, and quick-uvm refuses the configuration on every platform`
            : f.params.caseOnly
              ? `agents "${other}" and "${agent}" name the ${what} "${String(f.params.otherName)}" and "${String(f.params.name)}", which differ only by letter case — the two would be one file where the file system ignores case, and quick-uvm refuses the configuration on every platform`
              : `agents "${other}" and "${agent}" both name the ${what} "${String(f.params.name)}" — the two would be one generated file: quick-uvm refuses the configuration${
                  repair ? "" : "; name them apart in the YAML (the names a new agent would get are taken too)"
                }`
        );
        const fixes: StatusFix[] = repair
          ? [
              {
                label: `Give "${repair}" an interface and a sequence item of its own`,
                action: "giveAgentOwnNames",
                args: { agent: repair },
              },
            ]
          : [];
        for (const box of [...new Set([agent, other].filter(Boolean))]) {
          out.push({ scope: "agent", agent: box, severity: f.severity, message: msg, fixes });
        }
        break;
      }
      case "analysis-not-mapping": {
        // the bench's, not an element's: on the Env box
        const what = String(f.params.what);
        const msg = text(
          `analysis: is ${
            what === "empty-string"
              ? 'an empty string ("")'
              : what === "empty-list"
                ? "an empty list ([])"
                : what === "list"
                  ? "a list"
                  : what === "string"
                    ? "a text"
                    : "a value"
          }, not a mapping — quick-uvm refuses the configuration. Write it as a mapping (analysis: {}), or remove the key for the components quick-uvm infers`
        );
        out.push({ scope: "env", severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "replicas-packaged": {
        const msg = text(
          f.params.where === "composed"
            ? `agent "${agent}" is replicated in a block another bench composes — a composition carries one interface per block agent: quick-uvm refuses it`
            : `agent "${agent}" is replicated on a packaged bench — the packaged env does not carry the per-replica components: quick-uvm refuses it; switch the layout to flat`
        );
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "replicas-refused": {
        const why: Record<string, string> = {
          several: "at most one agent of a bench may use replicas",
          "not-sole": "a replicated agent must be the bench's only agent",
          domains: "replicas is not supported with clock: / reset: lists",
          reset: "replicas needs the reset driven by the testbench top (reset: {external: true})",
          "no-reset": "replicas needs a DUT with a reset port driven by the testbench top, and this DUT has none",
          inouts: "replicas does not support inouts yet",
          coverage: "replicas does not wire coverage yet",
          scoreboard: "next to replicas a scoreboard must be a plain single-stream one",
        };
        const msg = text(
          `agent "${agent}" is replicated: ${why[String(f.params.why)] ?? "the bench breaks a rule of replicas"} — quick-uvm refuses the configuration`
        );
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "reset-port-refused": {
        const why: Record<string, string> = {
          "not-input": "its reset_port is not one of its input ports",
          external: "it drives the reset through reset_port, and reset: {external: true} says the testbench top drives it",
          lists: "reset_port is not supported with clock: / reset: lists",
          "active-low": "reset_port_active_low needs a reset_port",
        };
        const msg = text(
          `agent "${agent}": ${why[String(f.params.why)] ?? "its reset_port is refused"} — quick-uvm refuses the configuration`
        );
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "composition-refused": {
        // the bench's, not an element's: on the Env box
        const what = String(f.params.what);
        const names = String(f.params.names ?? "");
        const [top, blocks] = names.split(", ");
        const msg = text(
          what === "idle"
            ? `quick-uvm refuses this composition: with auto_virtual_sequences: false, ${names} would have nothing to start (no active boundary agent) — name the top's own virtual sequence on the test, or leave the automatic sequence on`
            : what === "block-probes"
              ? `quick-uvm refuses this composition: block "${String(f.params.block)}" has probes (${names}) — compose a configuration of it without them`
              : what === "block-no-agent"
                ? `block "${String(f.params.block)}" has no agent yet, and quick-uvm refuses the composition: open ${names || "its configuration"} and add one`
              : what === "block-reset" || what === "block-reset-output"
                ? idleBlockResetWhy({ index: 0, block: String(f.params.block), agent: names, port, why: what === "block-reset" ? "passive" : "output" })
              : what === "reset-port"
                ? `quick-uvm refuses this composition: the boundary agent "${names}" has a port named "${port}", the reset its interface takes as an input — rename or remove the port`
              : what === "vseq-name"
                ? `quick-uvm refuses this composition: the virtual sequence "${names}" is named like another generated file — give it a name of its own`
                : `quick-uvm refuses this composition: the top's clock is in ${top} and its clocked blocks' in ${blocks} — give the top its clock in ${blocks}`
        );
        if (what.startsWith("block-")) {
          out.push({ scope: "subenv", name: String(f.params.block), severity: f.severity, message: msg, fixes: [] });
          break;
        }
        const about = what === "idle" ? { tests: names.split(", ") } : {};
        out.push({ scope: "env", ...about, severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "agent-block-refused": {
        const p = f.params as unknown as AgentBlockProblem & { repair?: string };
        const msg = text(`agent "${agent}" cannot run on block "${p.block}" (\`block:\`): ${agentBlockWhy(p)}`);
        const fixes: StatusFix[] = p.repair
          ? [
              {
                label:
                  p.repair === "clear"
                    ? `Run "${agent}" on the bench's own clock (no block:)`
                    : `Take the clock: / reset: of "${agent}" away`,
                action: "editAgent",
                args: { name: agent, field: "block", value: p.repair === "clear" ? "" : p.block },
              },
            ]
          : [];
        out.push({ scope: "agent", agent, severity: f.severity, message: msg, fixes });
        break;
      }
      case "probes-composed": {
        const msg = text(
          `this block has probes (${String(f.params.probes)}) and another bench composes it — quick-uvm refuses that composition; the block's own bench is not affected`
        );
        out.push({ scope: "env", severity: f.severity, message: msg, fixes: [] });
        break;
      }
      case "reset-undriven": {
        // the DUT's reset pin (RTL) and the Env box (TB root: the bench as a whole
        // does not elaborate) — the repair is the SAME gesture as the inspector's
        // "Driven by: the testbench top" row (`editReset set external true`)
        // `repair: clear` — the top cannot be the answer (the DUT has no such
        // port, or an agent drives the reset through `reset_port`): `dut.reset: ''`
        if (f.params.why === "passive") {
          const m = text(
            `reset "${port}" is a port of agent "${agent}" and every agent is passive: nothing drives it — quick-uvm refuses the configuration (remove the port from the agent, or make the agent active)`
          );
          out.push({ scope: "port", port, severity: f.severity, message: m, fixes: [] });
          out.push({ scope: "env", severity: f.severity, message: m, fixes: [] });
          break;
        }
        if (f.params.why === "beside" || f.params.why === "output") {
          const m = text(idleResetWhy({ agent, port, why: f.params.why === "output" ? "output" : "passive" }));
          out.push({ scope: "port", port, severity: f.severity, message: m, fixes: [] });
          out.push({ scope: "agent", agent, severity: f.severity, message: m, fixes: [] });
          out.push({ scope: "env", severity: f.severity, message: m, fixes: [] });
          break;
        }
        const clear = f.params.repair === "clear";
        const msg = text(
          clear
            ? f.params.why === "reset-port"
              ? `dut.reset names "${port}", which nobody drives — an agent drives the reset through reset_port, and quick-uvm refuses the configuration`
              : `dut.reset names "${port}", which is not a port of the DUT — the bench cannot connect it (tb_top would, and the bench would not elaborate)`
            : `reset "${port}" is driven by nobody: reset.external is false and no agent declares it — quick-uvm refuses the configuration`
        );
        const fixes: StatusFix[] = [
          clear
            ? {
                label: `Declare no reset port (dut.reset: '')`,
                action: "editReset",
                args: { op: "clear" },
              }
            : {
                label: `Let the testbench top drive "${port}" (reset: {external: true})`,
                action: "editReset",
                args: { op: "set", name: port, field: "external", value: "true" },
              },
        ];
        out.push({ scope: "port", port, severity: f.severity, message: msg, fixes });
        out.push({ scope: "env", severity: f.severity, message: msg, fixes });
        break;
      }
    }
  }
  return out;
}

/** the aggregated status of a decorated element: the maximum severity + the
 *  messages + the repairs on offer (docs/08 R3), de-duplicated by label+action */
export interface ElementStatus {
  severity: StatusSeverity;
  messages: string[];
  fixes: StatusFix[];
}

function addTo(
  map: Map<string, ElementStatus>,
  id: string,
  severity: StatusSeverity,
  message: string,
  fixes: StatusFix[] = []
): void {
  const cur = map.get(id);
  if (cur) {
    cur.messages.push(message);
    if (severity === "error") {
      cur.severity = "error"; // the error beats the warning
    }
    for (const f of fixes) {
      if (!cur.fixes.some((g) => g.label === f.label && g.action === f.action)) {
        cur.fixes.push(f);
      }
    }
  } else {
    map.set(id, { severity, messages: [message], fixes: [...fixes] });
  }
}

/** a node of the current RTL view, as much as the status mapping needs */
export interface StatusRtlCtx {
  /** the current view's module (schema: the instance's; symbol: the drawn one) */
  viewModule: string | null;
  /** the DUT module from YAML (overlay.dut); null without a configuration */
  dut: string | null;
  /** the scene nodes (schema only): the pins of the DUT instances get decorated */
  nodes: { id: string; module: string }[];
}

/**
 * The mapping of decorations onto the ids of an RTL view: the DUT ports get
 * decorated on the `<port>.X` flag/pin when the view ITSELF is the DUT, and on
 * the `<node>.X` pins of the DUT instances in a parent view. The agent/env
 * decorations have no RTL counterpart.
 */
export function statusIdsRtl(
  decos: StatusDeco[],
  ctx: StatusRtlCtx
): Map<string, ElementStatus> {
  const out = new Map<string, ElementStatus>();
  if (!ctx.dut) {
    return out;
  }
  for (const d of decos) {
    if (d.scope !== "port") {
      continue;
    }
    // the repairs ride along (Nov 2026): the RTL view is where "Set as DUT"
    // leaves the user, so the pin's badge must offer what the TB badge offers
    if (ctx.viewModule === ctx.dut) {
      addTo(out, `<port>.${d.port}`, d.severity, d.message, d.fixes);
    }
    for (const n of ctx.nodes) {
      if (n.module === ctx.dut) {
        addTo(out, `${n.id}.${d.port}`, d.severity, d.message, d.fixes);
      }
    }
  }
  return out;
}

/**
 * The mapping of decorations onto the ids of the current TB scene (`presentIds` = the
 * level's nodes): agent -> `agent:<nume>`; env -> the "env" node; at the root level
 * (agents are NOT visible, but env is), the agents' problems aggregate onto Env
 * (bubble-up) — otherwise the root would look clean with broken agents underneath.
 */
export function statusIdsTb(
  decos: StatusDeco[],
  presentIds: ReadonlySet<string>
): Map<string, ElementStatus> {
  const out = new Map<string, ElementStatus>();
  for (const d of decos) {
    if (d.scope === "port") {
      continue; // the DUT ports have no element of their own in the TB view
    }
    for (const t of ("tests" in d && d.tests) || []) {
      if (presentIds.has(`test:${t}`)) {
        addTo(out, `test:${t}`, d.severity, d.message, d.fixes);
      }
    }
    if (d.scope === "env") {
      if (presentIds.has("env")) {
        addTo(out, "env", d.severity, d.message, d.fixes);
      }
      continue;
    }
    // docs/08 R3 — scoreboard / coverage boxes are decorated like agents; at the
    // root level their problems bubble up onto Env, prefixed with the name
    // a scoreboard carries the diagram id in `key` (the ONE scheme, `#n` on
    // repeats); an entry the diagram does not draw has none and must NOT land on
    // the first box of that name — it bubbles onto Env instead
    const [id, owner] =
      d.scope === "scoreboard"
        ? [d.key ? `sb:${d.key}` : null, d.name]
        : d.scope === "coverage"
          ? [`cov:${d.agent}`, `${d.agent}_cov`]
          : d.scope === "subenv"
            ? [`sub:${d.name}`, d.name]
            : [`agent:${d.agent}`, d.agent];
    if (id && presentIds.has(id)) {
      addTo(out, id, d.severity, d.message, d.fixes);
    } else if (presentIds.has("env")) {
      addTo(out, "env", d.severity, `${owner}: ${d.message}`, d.fixes);
    }
  }
  return out;
}

/**
 * docs/08 R3 — the mapping of decorations onto the ids of the VERIFICATION TREE
 * (the same element ids as the diagram, minus the `v:` prefix): agents,
 * scoreboards and coverage rows, plus a bubble-up onto `env` so the parent row
 * never looks clean with broken children underneath. Ports have no row.
 */
export function statusIdsTree(decos: StatusDeco[]): Map<string, ElementStatus> {
  const out = new Map<string, ElementStatus>();
  for (const d of decos) {
    if (d.scope === "port") {
      continue;
    }
    for (const t of ("tests" in d && d.tests) || []) {
      addTo(out, `test:${t}`, d.severity, d.message, d.fixes);
    }
    if (d.scope === "env") {
      addTo(out, "env", d.severity, d.message, d.fixes);
      continue;
    }
    const [id, owner] =
      d.scope === "scoreboard"
        ? [d.key ? `sb:${d.key}` : null, d.name] // undrawn: no row, Env only
        : d.scope === "coverage"
          ? [`cov:${d.agent}`, `${d.agent}_cov`]
          : d.scope === "subenv"
            ? [`sub:${d.name}`, d.name]
            : [`agent:${d.agent}`, d.agent];
    if (id) {
      addTo(out, id, d.severity, d.message, d.fixes);
    }
    addTo(out, "env", d.severity, `${owner}: ${d.message}`);
  }
  return out;
}
