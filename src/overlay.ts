// The configuration overlay of the design views (docs/05): which agent claims
// which DUT pin, which pins carry a role (clock / reset / ignored), and how much
// of the DUT's boundary is mapped. Pure — no vscode, no file access — so the
// host (`ConfigService`) and the figure-capture script (`scripts/capture-shots
// .mjs`) build the SAME overlay from a configuration and a module definition.
//
// Tested in `npm run test:overlay`.

import type { ModuleDef } from "./model";
import { AGENT_PALETTE, type OverlayConfig, type PortRole } from "./protocol";
import {
  agentPorts,
  BOUNDARY_RESET,
  boundaryResetGenerated,
  dutClockPorts,
  isComposition,
  mappings,
  type QuvmAgent,
  type QuvmConfig,
} from "./quickuvm";

/**
 * @param def        the DUT module's definition (for the coverage figure);
 *                   undefined when the model does not have it
 * @param configPath the configuration's path as the inspector shows it
 * @param orphans    agent ports that no longer exist in the model (docs/03)
 * @param blocks     a composition's blocks by subenv name, as the host reads
 *                   them (`ConfigService.childConfigs`); unknown when absent
 */
export function overlayOf(
  cfg: QuvmConfig,
  def: ModuleDef | undefined,
  configPath: string | null,
  orphans: string[] = [],
  blocks?: Record<string, QuvmConfig | null | undefined> | null
): OverlayConfig {
  const agents = (cfg.agents ?? [])
    .filter((a): a is typeof a & { name: string } => Boolean(a.name))
    .map((a, i) => ({
      name: a.name,
      color: i % AGENT_PALETTE,
      pins: [...agentPorts(a).keys()],
    }));

  const roles: Record<string, PortRole> = {};
  for (const p of cfg.dut?.unverified_ports ?? []) {
    roles[p] = "ignored";
  }
  if (cfg.dut?.clock) {
    roles[cfg.dut.clock] = "clock";
  }
  if (cfg.dut?.reset) {
    roles[cfg.dut.reset] = "reset";
  }

  const claimed = new Set(agents.flatMap((a) => a.pins));
  // the clock's port is `clk` also where the file does not say it, and each domain of a
  // list has its own: quick-uvm connects them, so "1 unmapped port (clk)" was asked at
  // every generation of a bench that was complete
  for (const name of dutClockPorts(cfg)) {
    if (!roles[name] && !claimed.has(name) && (def?.ports ?? []).some((p) => p.name === name)) {
      roles[name] = "clock";
    }
  }
  // a composition's top is a shell, and for its boundary
  // agents without `block:` the top generates `rst_n` (quick-uvm 1.8.0,
  // QuickUVM#145) when a composed block is clocked with a top-driven reset.
  // Such an agent may not have a port of that name (1.8.0 refuses: its
  // interface would declare it twice), so the top's `rst_n` pin gets the reset
  // role — the gestures ("Agent from selection") skip it and the coverage
  // counts it mapped. Asked as for an agent still to be made (the first one
  // made from a selection); a block not read counts as one that waits (the
  // safe side: a gesture that skips the pin writes nothing refused). Only
  // `rst_n`: a pin named like another reset (`rst_ni`, `first`) is accepted.
  // An agent that already claims the pin keeps it (`checkConfig` judges it).
  if (isComposition(cfg) && !claimed.has(BOUNDARY_RESET) && !roles[BOUNDARY_RESET]) {
    const asked = { ...cfg, agents: [...mappings<QuvmAgent>(cfg.agents), { name: "" }] };
    const pin = (def?.ports ?? []).some((p) => p.name === BOUNDARY_RESET);
    if (pin && boundaryResetGenerated(asked, blocks) !== false) {
      roles[BOUNDARY_RESET] = "reset";
    }
  }
  const unmapped = (def?.ports ?? [])
    .map((p) => p.name)
    .filter((n) => !claimed.has(n) && !roles[n]);
  const total = def?.ports.length ?? 0;

  return {
    dut: cfg.dut?.name ?? null,
    configPath,
    agents,
    roles,
    coverage: { total, mapped: total - unmapped.length, unmapped },
    orphans,
  };
}
