// The WHOLE extension activated over a stub of `vscode`, on a real (temporary) folder:
// what the host suites need to reach the message routing, the services and the
// commands. The run is driven through what it returns:
//   settings / said / ran / log / diags / spawned   the settings; the messages shown,
//       the commands run, the Output channel, Problems, the programs started so far
//   answer.message(text, buttons), answer.pick(items, options), answer.box(options)
//       what the user presses (undefined = the message stays unanswered)
//   doc(path)      an open document: `set(text)` types in it, `save()` writes it;
//                  `refuseSave` makes the save fail
//   act(action, args, send)   an action of the side bar, or of `openFile(path).send`
//   trees[id].press(row) / .stuck(row) / .fold(row)   a press on a row of a tree, by the row's id
//   trees[id].drop([rows], on) / .row(id)             rows dropped on another; a row as the tree draws it
//   fire(kind, uri)           a file event of the configuration files
//   virtual[scheme]           the provider of a virtual document (a report)
// `asset(path)` replaces a file of the extension (the parser), so that a suite needs
// no Python. cwd = the repository.
import childProcess from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { askStub } from "./ask-stub.mjs";

let realSpawn;
export async function start({ ws, folders, settings = {}, answer = {}, asset = (p) => join(process.cwd(), p) }) {
  const G = (globalThis.__h = { ws, folders: folders ?? [ws], settings, said: [], ran: [], posts: [], views: {}, watch: [], docs: {}, answer, picks: [], diags: {}, log: [], spawned: [] });
  const spawn = (realSpawn ??= childProcess.spawn);
  childProcess.spawn = (cmd, ...rest) => { G.spawned.push(cmd); return spawn(cmd, ...rest); };
  const stub = `
  const G = globalThis.__h, fs = require("fs"), path = require("path");
  class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose: () => { this.l = this.l.filter((x) => x !== f); } }; }; } fire(x) { this.l.slice().forEach((f) => f(x)); } dispose() {} }
  const file = (p) => { p = path.resolve(p); return { fsPath: p, path: "/" + p.replace(/\\\\/g, "/"), scheme: "file", toString: () => "file:///" + p.replace(/\\\\/g, "/"), with() { return this; } }; };
  const any = () => new Proxy(function () {}, { get: (t, k) => (k === "then" || typeof k === "symbol" ? undefined : (t[k] ??= any())), apply: () => any(), construct: () => any() });
  const over = (known) => new Proxy(known, { get: (t, k) => (k in t ? t[k] : typeof k === "symbol" ? undefined : (t[k] = any())) });
  G.file = file; G.changedDoc = new EventEmitter(); G.savedDoc = new EventEmitter(); G.changedCfg = new EventEmitter();
  const docOf = (u) => { const k = u.fsPath; if (G.docs[k] && (G.docs[k].isDirty || G.docs[k].disk === (fs.existsSync(k) ? fs.readFileSync(k, "utf8") : null))) return G.docs[k];
    let text = fs.readFileSync(k, "utf8");
    const d = { uri: u, fileName: k, isDirty: false, version: 1, eol: 1, disk: text, lineCount: 1, getText: () => text, lineAt: (n) => ({ range: { end: { line: n } } }), positionAt: (o) => ({ o, line: 0, character: 0 }), offsetAt: (p) => p.o ?? 0,
      set: (t) => { text = t; d.isDirty = t !== d.disk; d.version++; G.changedDoc.fire({ document: d, contentChanges: [] }); },
      save: async () => { if (d.refuseSave) return false; fs.writeFileSync(k, text); d.disk = text; d.isDirty = false; G.savedDoc.fire(d); return true; } };
    return (G.docs[k] = d); };
  G.doc = (p) => docOf(file(p));
  const say = (kind) => async (m, ...rest) => { const o = rest.find((r) => r && typeof r === "object" && !Array.isArray(r)); const b = rest.filter((r) => typeof r === "string"); G.said.push(kind + ": " + m + (o?.detail ? " | " + o.detail : "") + (b.length ? "  [" + b.join("] [") + "]" : "")); const a = G.answer.message?.(m, b, o); return a === undefined ? new Promise(() => {}) : a ?? undefined; };
  const wf = G.folders.map((f, i) => ({ uri: file(f), name: path.basename(f), index: i }));
  const inside = (p, f) => p === f || p.startsWith(f + path.sep);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]);
  const W = () => module.exports.window;
${askStub}  module.exports = {
    EventEmitter, DataTransferItem: class { constructor(v) { this.value = v; } }, TreeItem: class {}, ThemeIcon: class {}, ThemeColor: class {}, EndOfLine: { LF: 1, CRLF: 2 }, DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 }, ViewColumn: { Beside: -2 }, ConfigurationTarget: { Global: 1, Workspace: 2 }, ProgressLocation: { Window: 10 }, FileType: { File: 1, Directory: 2 },
    Range: class { constructor(a, b) { this.start = a; this.end = b; } }, Position: class { constructor(l, c) { this.line = l; this.character = c; } },
    Diagnostic: class { constructor(r, m, s) { this.range = r; this.message = m; this.severity = s; } }, RelativePattern: class { constructor(b, p) { this.base = b; this.pattern = p; } },
    WorkspaceEdit: class { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push(["replace", u, r, t]); } createFile(u, o) { this.ops.push(["create", u, o]); } },
    Uri: { file, from: (c) => ({ ...c, toString: () => c.scheme + ":" + c.path }), joinPath: (u, ...p) => file(path.join(u.fsPath, ...p)), parse: (s) => file(s.replace("file:///", "")) },
    l10n: { t: (s, ...a) => String(s).replace(/\\{(\\d+)\\}/g, (_, i) => a[i]) },
    languages: over({ createDiagnosticCollection: (n) => { const m = (G.diags[n] = new Map()); return { set: (u, d) => void m.set(u.fsPath, d), clear: () => m.clear(), delete: (u) => void m.delete(u.fsPath), dispose() {} }; } }),
    commands: over({ registerCommand: (id, f) => { (G.commands ??= {})[id] = f; return { dispose() {} }; }, executeCommand: async (id, ...a) => { G.ran.push([id, ...a]); return G.commands[id]?.(...a); } }),
    window: over({
      createOutputChannel: () => ({ appendLine: (s) => { G.log.push(s); }, show() {}, dispose() {} }),
      showInformationMessage: say("info"), showWarningMessage: say("warning"), showErrorMessage: say("error"),
      withProgress: (o, f) => f(),
      createInputBox, createQuickPick,
      showInputBox: async (o) => { G.picks.push("box: " + o.title); return G.answer.box ? G.answer.box(o) : o.value; },
      showQuickPick: async (items, o) => { items = await items; G.picks.push("pick: " + o?.title + " -> " + items.map((i) => i.label ?? i).join(" / ")); if (G.answer.pick) { const r = G.answer.pick(items, o); if (r !== undefined) return r ?? undefined; } return o?.canPickMany ? items.filter((i) => i.picked) : items[0]; },
      showOpenDialog: async (o) => G.answer.open?.(o)?.map(file),
      registerWebviewViewProvider: (id, p) => { G.views[id] = p; return { dispose() {} }; },
      // as VS Code does it: a press selects the row and runs its command; a press on a row STUCK at the top only selects it; a press on the arrow of a stuck row selects it and folds it; a reveal reports its selection before it is answered
      createTreeView: (id, o) => { const m = new EventEmitter(), fold = new EventEmitter(), p = o.treeDataProvider; let now; const select = (n) => { const k = p.getTreeItem(n).id; if (k !== now) { now = k; m.fire({ selection: [n] }); } };
        const row = (id, of) => { for (const n of p.getChildren(of) ?? []) { const r = p.getTreeItem(n).id === id ? n : row(id, n); if (r) return r; } };
        // the rows dragged and dropped on another one, as the drag and drop controller gets them
        const drop = async (ids, on) => { const d = new Map(), c = o.dragAndDropController; c.handleDrag(ids.map((i) => row(i)), d); await c.handleDrop(row(on), d); };
        return ((G.trees ??= {})[id] = over({ visible: true, drop, row: (id) => { const n = row(id); return n && p.getTreeItem(n); }, onDidChangeSelection: m.event, onDidCollapseElement: fold.event, onDidExpandElement: () => ({ dispose() {} }), fold: (id) => { const n = row(id); select(n); fold.fire({ element: n }); }, reveal: async (n) => select(n), stuck: (id) => select(row(id)), press: (id) => { const n = row(id); select(n); const c = p.getTreeItem(n).command; return G.commands[c.command](...c.arguments); }, get now() { return now; } })); },
      registerCustomEditorProvider: (id, p) => { G.editor = p; return { dispose() {} }; },
      createWebviewPanel: () => { const m = new EventEmitter(); G.panelPosts = []; G.panelSend = (x) => m.fire(x); return { reveal() {}, active: true, title: "", onDidChangeViewState: () => undefined, onDidDispose: () => undefined, webview: { cspSource: "", asWebviewUri: (u) => u, html: "", onDidReceiveMessage: m.event, postMessage: async (x) => void G.panelPosts.push(x) } }; },
      visibleTextEditors: [], activeTextEditor: undefined,
    }),
    workspace: over({
      workspaceFolders: wf, get textDocuments() { return Object.values(G.docs); },
      onDidChangeTextDocument: G.changedDoc.event, onDidSaveTextDocument: G.savedDoc.event, onDidChangeConfiguration: G.changedCfg.event, onDidCloseTextDocument: () => ({ dispose() {} }),
      // VS Code: relative to the INNERMOST folder that holds the file; with several folders its NAME is put in front unless told not to
      asRelativePath: (u, inc) => { const p = path.resolve(u.fsPath ?? u); const f = wf.filter((x) => inside(p, x.uri.fsPath)).sort((a, b) => b.uri.fsPath.length - a.uri.fsPath.length)[0]; if (!f) return p.replace(/\\\\/g, "/"); const r = path.relative(f.uri.fsPath, p).replace(/\\\\/g, "/"); return (inc ?? wf.length > 1) ? f.name + "/" + r : r; },
      getConfiguration: () => ({ get: (k, d) => (k in G.settings ? G.settings[k] : d), inspect: () => undefined, update: async (k, v) => { G.settings[k] = v; G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" || s === "quickuvm." + k }); } }),
      findFiles: async (p) => { const pat = String(p.pattern ?? p); const roots = p.base ? [(p.base.uri ?? p.base).fsPath] : wf.map((f) => f.uri.fsPath); const ext = pat.includes("quickuvm.yaml") ? ".quickuvm.yaml" : ".sv"; const out = String(G.settings.outputDir ?? "tb"); return roots.flatMap(walk).filter((f) => f.endsWith(ext) && !(ext === ".sv" && inside(f, path.resolve(roots[0], out)))).map(file); },
      openTextDocument: async (u) => (u.fsPath ? docOf(u) : { uri: u }), // (a virtual document has no file)
      applyEdit: async (e) => { if (G.refuseEdit) return false; for (const [op, u, a, t] of e.ops) { if (op === "create") { if (!fs.existsSync(u.fsPath)) { fs.writeFileSync(u.fsPath, Buffer.from(a.contents)); setTimeout(() => G.fire("create", u), G.lag ?? 150); } continue; } const d = docOf(u), s = d.getText(); d.set(s.slice(0, a.start.o) + t + s.slice(a.end.o)); } return true; },
      createFileSystemWatcher: (g) => { const w = { g: String(g.pattern ?? g), base: g.base?.uri?.fsPath ?? g.base?.fsPath ?? g.base, create: [], delete: [], change: [] }; G.watch.push(w); const on = (k) => (f) => { w[k].push(f); return { dispose() {} }; }; return { onDidCreate: on("create"), onDidDelete: on("delete"), onDidChange: on("change"), dispose() { w.gone = true; } }; },
      registerTextDocumentContentProvider: (scheme, p) => { (G.virtual ??= {})[scheme] = p; return { dispose() {} }; },
      fs: over({ readDirectory: async (u) => fs.readdirSync(u.fsPath, { withFileTypes: true }).map((e) => [e.name, e.isDirectory() ? 2 : 1]), createDirectory: async (u) => fs.mkdirSync(u.fsPath, { recursive: true }), stat: async (u) => fs.statSync(u.fsPath), readFile: async (u) => fs.readFileSync(u.fsPath), writeFile: async (u, b) => fs.writeFileSync(u.fsPath, b) }),
    }),
  };
  G.fire = (kind, u) => G.watch.filter((w) => !w.gone && w.g.includes("quickuvm.yaml") === u.fsPath.endsWith(".quickuvm.yaml")).forEach((w) => w[kind].forEach((f) => f(u)));
  Object.setPrototypeOf(module.exports, over({}));`;
  const out = join(mkdtempSync(join(tmpdir(), "quickuvm-host-")), "host.cjs");
  await esbuild.build({ entryPoints: ["src/extension.ts"], outfile: out, bundle: true, format: "cjs", platform: "node", logLevel: "silent",
    plugins: [{ name: "stub", setup(b) { b.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "stub" })); b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: stub, resolveDir: "." })); } }] });
  const mod = (await import(pathToFileURL(out))).default;
  const store = new Map();
  const mem = { get: (k, d) => store.get(k) ?? d, update: async (k, v) => void store.set(k, v) };
  const uriOf = (p) => G.file(p);
  await mod.activate({ subscriptions: [], workspaceState: mem, globalState: mem, extensionUri: uriOf(process.cwd()), extensionPath: process.cwd(), storageUri: uriOf(join(ws, ".store")), globalStorageUri: uriOf(join(ws, ".store")), asAbsolutePath: asset });
  G.views["quickuvm.actions"].resolveWebviewView({ visible: true, webview: { cspSource: "", asWebviewUri: (u) => u, onDidReceiveMessage: (f) => void (G.side = f), postMessage: async (m) => void G.posts.push(m) }, onDidChangeVisibility: () => undefined });
  G.openFile = (p) => { const posts = []; let send; G.editor.resolveCustomTextEditor(G.doc(p), { active: false, onDidChangeViewState: () => undefined, onDidDispose: () => undefined, webview: { cspSource: "", asWebviewUri: (u) => u, onDidReceiveMessage: (f) => void (send = f), postMessage: async (m) => void posts.push(m) } }); send({ v: 1, type: "ready" }); return { posts, send }; };
  G.act = (action, args = {}, send = G.side) => send({ v: 1, type: "action/request", action, args });
  return G;
}
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (ok, ms = 60000) => { for (let i = 0; i < ms / 100 && !ok(); i++) await wait(100); return ok(); };
