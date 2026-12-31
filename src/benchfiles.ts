// Which files a bench is made from: the configuration, the blocks it composes at any
// depth, and the manifests of the VIPs they reference. Two questions are asked of it:
// what must be SAVED before quick-uvm runs (the text of the editors decides what is
// composed), and whether what quick-uvm said is still about the files on the DISK
// (`savedKey`) — a document that is being typed in says nothing about that: the save
// before the last keystroke may not have been asked about yet.

import { createHash } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { parseQuvm } from "./yamlops";

/** one spelling per file: `config: Chan.quickuvm.yaml` opens chan.quickuvm.yaml where
 *  the file system ignores letter case, and the editor has it under the other name */
function pathKey(p: string): string {
  const full = path.resolve(p);
  return process.platform === "win32" || process.platform === "darwin"
    ? full.toLowerCase()
    : full;
}

/** the open document of a file, whatever the spelling of its path; the one with
 *  unsaved edits when two spellings are open */
export function openDoc(uri: vscode.Uri): vscode.TextDocument | undefined {
  const key = pathKey(uri.fsPath);
  const open = vscode.workspace.textDocuments.filter(
    (d) => d.uri.scheme === "file" && pathKey(d.uri.fsPath) === key
  );
  return open.find((d) => d.isDirty) ?? open[0];
}

async function readDisk(uri: vscode.Uri): Promise<Uint8Array | null> {
  try {
    return await vscode.workspace.fs.readFile(uri);
  } catch {
    return null; // left to quick-uvm, which names it
  }
}

async function readShown(uri: vscode.Uri): Promise<Uint8Array | null> {
  const doc = openDoc(uri);
  return doc ? Buffer.from(doc.getText()) : readDisk(uri);
}

/** `list[].key` as files, relative to the configuration that names them */
function named(from: vscode.Uri, list: unknown, key: string): vscode.Uri[] {
  return (Array.isArray(list) ? list : [])
    .map((e: Record<string, unknown> | null) => e?.[key])
    .filter((p): p is string => typeof p === "string" && p !== "")
    .map((p) => vscode.Uri.file(path.resolve(path.dirname(from.fsPath), p)));
}

/** a configuration and the blocks it composes, nested ones included, each once, with
 *  the text `read` gives it */
async function walk(
  top: vscode.Uri,
  read: (uri: vscode.Uri) => Promise<Uint8Array | null>
): Promise<{ uri: vscode.Uri; bytes: Uint8Array | null; cfg: ReturnType<typeof parseQuvm> }[]> {
  const queue = [top];
  const seen = new Set([pathKey(top.fsPath)]);
  const out = [];
  for (const uri of queue) {
    const bytes = await read(uri);
    const cfg = parseQuvm(Buffer.from(bytes ?? []).toString("utf8"));
    out.push({ uri, bytes, cfg });
    for (const child of named(uri, cfg.subenvs, "config")) {
      if (!seen.has(pathKey(child.fsPath))) {
        seen.add(pathKey(child.fsPath));
        queue.push(child);
      }
    }
  }
  return out;
}

/** the configuration and its blocks, as the editors show them, else as on the disk */
export async function benchFiles(top: vscode.Uri): Promise<vscode.Uri[]> {
  return (await walk(top, readShown)).map((f) => f.uri);
}

/** The files quick-uvm reads for this configuration that the watcher of the workspace's
 *  `*.quickuvm.yaml` does not see: the VIP manifests, and blocks of another name or of
 *  another folder. A VIP generated again in a terminal changes what its consumer's
 *  bench has to be, and nothing asked. */
export async function unwatchedFiles(top: vscode.Uri): Promise<vscode.Uri[]> {
  const out = new Map<string, vscode.Uri>();
  for (const f of await walk(top, readShown)) {
    const seen =
      f.uri.path.endsWith(".quickuvm.yaml") && vscode.workspace.getWorkspaceFolder(f.uri);
    for (const uri of [...(seen ? [] : [f.uri]), ...named(f.uri, f.cfg.agents, "from_vip")]) {
      out.set(pathKey(uri.fsPath), uri);
    }
  }
  return [...out.values()];
}

/** The bench as SAVED: every file quick-uvm reads to answer about this configuration,
 *  with the hash of its bytes. Equal keys = the same question. */
export async function savedKey(top: vscode.Uri): Promise<string> {
  const line = (uri: vscode.Uri, bytes: Uint8Array | null): string =>
    `${uri.fsPath}:${bytes ? createHash("sha1").update(bytes).digest("hex") : "-"}`;
  const out: string[] = [];
  for (const f of await walk(top, readDisk)) {
    out.push(line(f.uri, f.bytes));
    for (const vip of named(f.uri, f.cfg.agents, "from_vip")) {
      out.push(line(vip, await readDisk(vip)));
    }
  }
  return out.join("\n");
}
