// The Python packages the extension runs, and how a missing one is recognized and
// installed. Pure (`test:requirements`): the host part is `install.ts`.

import { MIN_GENERATOR } from "./quickuvm";

export type Tool = "pyslang" | "quick-uvm";

/** what pip is asked to install. quick-uvm is NOT on PyPI: its bare name there is
 *  nobody's, so it must never be written after `pip install` — whoever registers it
 *  would be installed. The archive of the release tag needs no git. */
export const PIP_SPEC: Record<Tool, string> = {
  pyslang: "pyslang>=11.0,<13", // the same as backend/requirements.txt
  "quick-uvm": `https://github.com/arcadie-cracan/QuickUVM/archive/refs/tags/v${MIN_GENERATOR}.zip`,
};

export function pipArgs(tool: Tool): string[] {
  return ["-m", "pip", "install", PIP_SPEC[tool]];
}

/** the command as a person would type it, for a message */
export function pipCommand(tool: Tool, python: string): string {
  const quoted = /\s/.test(python) ? `"${python}"` : python;
  return `${quoted} -m pip install "${PIP_SPEC[tool]}"`;
}

/** which of the tools a Python process says it does not have. A missing submodule
 *  (`pyslang.driver`) is a version too old to have it: the same installation */
export function missingTool(stderr: string): Tool | null {
  const m = /^ModuleNotFoundError: No module named '(pyslang|quick_uvm)(?:\.[\w.]+)?'/m.exec(stderr);
  return m ? (m[1] === "pyslang" ? "pyslang" : "quick-uvm") : null;
}
