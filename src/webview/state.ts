// The webview's view-model, shared by the diagram (main.ts) and the inspector
// (inspector-view.ts) so both can be rendered from the same messages.

import type { ResultsSnapshot } from "../results";
import type { ProjectModel } from "../model";
import type { OverlayConfig, ProposalSet, StatusDeco, ViewMode } from "../protocol";
import type { QuvmConfig } from "../quickuvm";
import type { ResolvedConfig } from "../resolved";

export interface State {
  model: ProjectModel | undefined;
  viewId: string | undefined;
  /** the display mode of the current view (docs/05) */
  mode: ViewMode;
  selection: Set<string>;
  /** the state derived from the QuickUVM YAML; null = no configuration */
  overlay: OverlayConfig | null;
  /** the parsed configuration + its path, for the verification (TB) view (docs/05) */
  config: QuvmConfig | null;
  configPath: string | null;
  /** docs/07 P3c — agents of each composed child, by subenv name (cross-block
   *  scoreboard endpoints are `<subenv>.<agent>`, declared in another file) */
  childAgents: Record<string, string[]>;
  /** the composed blocks' and the VIP agents' configurations (`config/full.children`) */
  children?: Record<string, QuvmConfig>;
  /** the host's count of renamed configuration fields (`config/full.renames`) */
  renames?: number;
  /** docs/07 — the effective topology from `quick-uvm resolve`: what the generator
   *  supplies that the config never mentions, drawn as GHOSTS (src/resolved.ts).
   *  null when quick-uvm is older than 1.1.0 or the config does not resolve. */
  resolved: ResolvedConfig | null;
  /** docs/08 R3 — the quick-uvm status decorations (status/decorations), so the
   *  Properties panel can list a selected component's problems and repairs */
  statusDecos: StatusDeco[];
  /** docs/08 R25 — the last regression's results (`results/full`), by diagram
   *  id; null = nothing to show */
  results: {
    snapshot: ResultsSnapshot;
    at: number | null;
    stale: boolean;
    covStale: boolean;
    unparsed: number;
  } | null;
  /** the current level of the verification (TB) view (D24): "", "env", "agent:X" */
  tbFocus: string;
  /** docs/08 R12 — the designer-assistance proposals of the view the host shows
   *  (`proposals/full`); the strip renders them while the view matches */
  proposals: ProposalSet | null;
  // the pan/zoom transform of the view
  tx: number;
  ty: number;
  k: number;
}
