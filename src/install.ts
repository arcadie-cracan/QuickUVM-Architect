// "Install" on the message that says a Python package is missing: pip run as a VS
// Code task, in the terminal, by the same Python the extension uses. Nothing is
// installed without the press, and the message shows the command.

import * as vscode from "vscode";
import { Tool, missingTool, pipArgs, pipCommand } from "./requirements";

/** the messages on screen or answered, so that every save does not ask again;
 *  taken out when the tool answers (`toolFound`) */
const asked = new Set<Tool>();

export function toolFound(tool: Tool): void {
  asked.delete(tool);
}

export function cannotStartPython(python: string): void {
  void vscode.window
    .showErrorMessage(
      vscode.l10n.t(
        'QuickUVM Architect: cannot start "{0}" — check the quickuvm.python setting.',
        python
      ),
      vscode.l10n.t("Open Settings")
    )
    .then((pick) => {
      if (pick) {
        void vscode.commands.executeCommand("workbench.action.openSettings", "quickuvm.python");
      }
    });
}

/**
 * Says that `stderr` is a missing package's and offers to install it.
 * @param always false = once until the tool is found (the parser runs on every save)
 * @returns the missing tool, or null when the failure is something else
 */
export function offerInstall(
  stderr: string,
  python: string,
  after: () => void,
  always = false
): Tool | null {
  const tool = missingTool(stderr);
  if (!tool || (asked.has(tool) && !always)) {
    return tool;
  }
  asked.add(tool);
  const install = vscode.l10n.t("Install");
  const settings = vscode.l10n.t("Open Settings");
  void vscode.window
    .showErrorMessage(
      vscode.l10n.t(
        "QuickUVM Architect needs {0}, and the Python it uses does not have it. To install it: {1}",
        tool,
        pipCommand(tool, python)
      ),
      install,
      settings
    )
    .then((pick) => {
      if (pick === settings) {
        void vscode.commands.executeCommand("workbench.action.openSettings", "quickuvm.python");
      } else if (pick === install) {
        void runPip(tool, python, after);
      }
    });
  return tool;
}

async function runPip(tool: Tool, python: string, after: () => void): Promise<void> {
  const task = new vscode.Task(
    { type: "process" },
    vscode.TaskScope.Workspace,
    vscode.l10n.t("install {0}", tool),
    "QuickUVM Architect",
    // a process, not a shell line: no quoting rules of three shells to respect
    new vscode.ProcessExecution(python, pipArgs(tool))
  );
  // listened to before the start: a pip that fails at once may end first
  const done = vscode.tasks.onDidEndTaskProcess((e) => {
    if (e.execution.task.name !== task.name || e.execution.task.source !== task.source) {
      return;
    }
    done.dispose();
    if (e.exitCode === 0) {
      toolFound(tool);
      after();
    }
    // a failed pip has said why in the terminal
  });
  await vscode.tasks.executeTask(task);
}
