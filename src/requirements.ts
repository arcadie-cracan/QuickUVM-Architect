// The Python packages the extension runs, and how a missing one is recognized and
// installed. Pure (`test:requirements`): the host part is `install.ts`.

export type Tool = "pyslang" | "quick-uvm";

/** The quick-uvm that is installed for a user who has none: the newest release the
 *  end-to-end tests pass on. Not the oldest that is accepted (`MIN_GENERATOR`): a
 *  new user should not start with defects a later release has fixed. */
export const INSTALL_GENERATOR = "1.12.0";

/** what pip is asked to install. quick-uvm is NOT on PyPI: its bare name there is
 *  nobody's, so it must never be written after `pip install` — whoever registers it
 *  would be installed. The archive of the release tag needs no git. */
export const PIP_SPEC: Record<Tool, string> = {
  pyslang: "pyslang>=11.0,<13", // the same as backend/requirements.txt
  "quick-uvm": `https://github.com/arcadie-cracan/QuickUVM/archive/refs/tags/v${INSTALL_GENERATOR}.zip`,
};

export function pipArgs(tool: Tool): string[] {
  return ["-m", "pip", "install", PIP_SPEC[tool]];
}

/** the command as a person would type it, for a message */
export function pipCommand(tool: Tool, python: string): string {
  const quoted = /\s/.test(python) ? `"${python}"` : python;
  return `${quoted} -m pip install "${PIP_SPEC[tool]}"`;
}

/** what `python` exits with on a Windows without Python: it is the Microsoft Store's
 *  alias, which starts, says "Python was not found" and stops */
export const NO_PYTHON = 9009;

/** Why the parser failed when no error has a place in a source: its first `error:`
 *  line, else the last line it wrote (a Python exception's) */
export function failureLine(stderr: string): string {
  const lines = stderr.split(/\r?\n/).filter((l) => l.trim());
  const error = lines.find((l) => l.startsWith("error: "));
  return (error?.slice("error: ".length) ?? lines.at(-1) ?? "").trim();
}

/** which of the tools a Python process says it does not have. A missing submodule
 *  (`pyslang.driver`) is a version too old to have it: the same installation */
export function missingTool(stderr: string): Tool | null {
  const m = /^ModuleNotFoundError: No module named '(pyslang|quick_uvm)(?:\.[\w.]+)?'/m.exec(stderr);
  return m ? (m[1] === "pyslang" ? "pyslang" : "quick-uvm") : null;
}
