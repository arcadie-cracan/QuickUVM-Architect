// Names that a generated class has already — PURE (no vscode, no yaml): the panel,
// the mutations (src/yamlops.ts) and the findings (src/configcheck.ts) ask here.
//
// A class cannot be named like a member of the class it is used in: inside that
// class the name is the member. quick-uvm 1.13.0 refuses such a configuration; the
// releases before it generated most of them, and the bench compiled in some
// simulators or in none. The lists are the generator's own (`quick_uvm/models.py`),
// UVM 1.2 and IEEE 1800.2 together; scenario 30 of `test:e2e` compares them.

import { coveredAgent } from "./coverage";
import {
  isComposition,
  type QuvmAgent,
  type QuvmConfig,
  type QuvmPort,
  type QuvmScoreboard,
} from "./quickuvm";
import { knobView, type Blocks } from "./knobs";
import { no, sequencesOf, yes } from "./sequences";

const words = (text: string): readonly string[] => text.trim().split(/\s+/);

/** what every sequence has from UVM: its variables (`_UVM_SEQ_VARIABLES`) ... */
export const UVM_SEQUENCE_VARIABLES = words(`
    accept_time begin_event begin_time children_array do_not_randomize end_event end_time
    events initiator is_rel_default issued1 issued2 m_sequencer param_sequencer req
    response_queue response_queue_depth response_queue_error_report_disabled
    response_queue_error_report_enabled rsp seq_kind starting_phase stream_handle
    tr_recorder type_name use_uvm_seeding wait_rel_default
`);
/** ... and its methods (`_UVM_SEQ_METHODS`) */
export const UVM_SEQUENCE_METHODS = words(`
    accept_tr begin_child_tr begin_tr body clear_response_queue clone compare
    constraint_mode convert2string copy create create_and_start_sequence_by_name create_item
    disable_recording do_accept_tr do_begin_tr do_compare do_copy do_end_tr do_execute_op
    do_kill do_pack do_print do_record do_sequence_kind do_unpack enable_recording end_tr
    finish_item get_accept_time get_active_policy get_automatic_phase_objection
    get_base_response get_begin_time get_current_item get_depth get_end_time get_event_pool
    get_full_name get_initiator get_inst_count get_inst_id get_name get_object_type
    get_parent_sequence get_priority get_randstate get_response get_response_queue_depth
    get_response_queue_error_report_disabled get_response_queue_error_report_enabled
    get_root_sequence get_root_sequence_name get_seq_kind get_sequence get_sequence_by_name
    get_sequence_id get_sequence_path get_sequence_state get_sequencer get_starting_phase
    get_tr_handle get_transaction_id get_type get_type_name get_use_response_handler
    get_use_sequence_info get_uvm_seeding grab has_lock is_active is_blocked is_item
    is_recording_enabled is_relevant kill lock mid_do num_sequences pack pack_bytes
    pack_ints pack_longints pop_active_policy post_body post_do post_randomize post_start
    pre_body pre_do pre_randomize pre_start print print_sequence_info push_active_policy
    put_base_response put_response rand_mode randomize record reseed response_handler
    send_request set_automatic_phase_objection set_depth set_id_info set_initiator
    set_int_local set_item_context set_local set_name set_object_local set_parent_sequence
    set_priority set_randstate set_response_queue_depth
    set_response_queue_error_report_disabled set_response_queue_error_report_enabled
    set_sequence_id set_sequencer set_starting_phase set_string_local set_transaction_id
    set_use_sequence_info set_uvm_seeding sprint srandom start start_item ungrab unlock
    unpack unpack_bytes unpack_ints unpack_longints use_response_handler
    uvm_get_report_object uvm_process_report_message uvm_report uvm_report_enabled
    uvm_report_error uvm_report_fatal uvm_report_info uvm_report_warning wait_for_grant
    wait_for_item_done wait_for_relevant wait_for_sequence_state
`);
/** what every component has, a test among them (`_UVM_COMPONENT_MEMBERS`) */
export const UVM_COMPONENT_MEMBERS = words(`
    accept_tr all_dropped apply_config_settings begin_child_tr begin_tr build build_phase
    check check_config_usage check_phase clone compare configure_phase connect connect_phase
    constraint_mode convert2string copy create create_component create_object define_domain
    die do_accept_tr do_begin_tr do_compare do_copy do_end_tr do_execute_op do_flush do_pack
    do_print do_record do_resolve_bindings do_unpack dropped dump_report_state
    enable_stop_interrupt end_of_elaboration end_of_elaboration_phase end_tr event_pool
    extract extract_phase final_phase flush free_tr_stream get_active_policy get_child
    get_children get_config_int get_config_object get_config_string get_depth get_domain
    get_first_child get_full_name get_inst_count get_inst_id get_name get_next_child
    get_num_children get_object_type get_parent get_randstate get_recording_enabled
    get_report_action get_report_file_handle get_report_handler
    get_report_max_verbosity_level get_report_server get_report_verbosity_level
    get_tr_database get_tr_stream get_type get_type_name get_uvm_seeding has_child kill
    lookup main_phase massage_scope pack pack_bytes pack_ints pack_longints phase_ended
    phase_ready_to_end phase_started pop_active_policy post_configure_phase post_main_phase
    post_randomize post_reset_phase post_shutdown_phase pre_abort pre_configure_phase
    pre_main_phase pre_randomize pre_reset_phase pre_shutdown_phase print print_config
    print_config_matches print_config_settings print_config_with_audit print_enabled
    print_override_info push_active_policy raised rand_mode randomize record record_error_tr
    record_event_tr recording_detail report report_error_hook report_fatal_hook
    report_header report_hook report_info_hook report_phase report_summarize
    report_warning_hook reseed reset_phase reset_report_handler resolve_bindings resume run
    run_phase set_config_int set_config_object set_config_string set_domain
    set_inst_override set_inst_override_by_type set_int_local set_local set_name
    set_object_local set_phase_imp set_randstate set_recording_enabled
    set_recording_enabled_hier set_report_default_file set_report_default_file_hier
    set_report_handler set_report_id_action set_report_id_action_hier set_report_id_file
    set_report_id_file_hier set_report_id_verbosity set_report_id_verbosity_hier
    set_report_max_quit_count set_report_severity_action set_report_severity_action_hier
    set_report_severity_file set_report_severity_file_hier set_report_severity_id_action
    set_report_severity_id_action_hier set_report_severity_id_file
    set_report_severity_id_file_hier set_report_severity_id_override
    set_report_severity_id_verbosity set_report_severity_id_verbosity_hier
    set_report_severity_override set_report_verbosity_level set_report_verbosity_level_hier
    set_string_local set_tr_database set_type_override set_type_override_by_type
    set_uvm_config set_uvm_seeding shutdown_phase sprint srandom start_of_simulation
    start_of_simulation_phase status stop stop_phase suspend tr_database type_name unpack
    unpack_bytes unpack_ints unpack_longints use_automatic_config use_uvm_seeding
    uvm_get_report_object uvm_process_report_message uvm_report uvm_report_enabled
    uvm_report_error uvm_report_fatal uvm_report_info uvm_report_warning
`);
/** what UVM calls ON a sequence item (`_UVM_ITEM_CALLS`): a port of that name hides it */
export const UVM_ITEM_CALLS = words(`
    get_end_time get_event_pool get_full_name get_initiator get_inst_count get_inst_id
    get_parent_sequence get_root_sequence get_root_sequence_name get_sequence_id
    get_sequence_path get_sequencer get_tr_handle get_transaction_id get_use_sequence_info
    set_item_context set_name set_parent_sequence set_sequence_id set_sequencer
    set_transaction_id set_use_sequence_info uvm_get_report_object
    uvm_process_report_message uvm_report uvm_report_enabled uvm_report_error
    uvm_report_fatal uvm_report_info uvm_report_warning
`);

const SEQUENCE = new Set([...UVM_SEQUENCE_VARIABLES, ...UVM_SEQUENCE_METHODS]);
const COMPONENT = new Set([...UVM_COMPONENT_MEMBERS, "type_id"]);
/** what a generated test has beside UVM's members: the environment, its
 *  configuration, the factory, the sequence it starts, `run_phase`'s argument */
const TEST_OWN = ["e", "env_cfg", "factory", "seq", "phase"];
/** what the generated environment has of its own, whatever the bench holds */
const ENV_OWN = [
  "env_cfg", "phase", "build_phase", "connect_phase", "type_id", "type_name", "get_type",
  "get_type_name", "get_object_type",
];
/** the functions of a sequence item its own class writes, or has from the language */
const ITEM_OWN = [
  "create", "type_id", "get_type", "get_object_type", "convert2string", "do_print",
  "input2string", "output2string", "randomize", "srandom", "rand_mode", "get_randstate",
  "set_randstate", "constraint_mode", "pre_randomize", "post_randomize", ...UVM_ITEM_CALLS,
];

/** why a name is taken where the class, the instance or the field of that name is used */
export type NameWhy =
  /** every sequence has the name, from UVM or from the generated class */
  | "sequence"
  /** every test has it */
  | "test"
  /** the class is started by test `by`, which has a member of that name */
  | "started"
  /** the class is started by sequence `by`, where something else has that name */
  | "handle"
  /** the generated environment has a member, or names a class, of that name; `by`:
   *  whose it is, when it follows from another name of the configuration */
  | "environment"
  /** the class `env_cfg` of an agent `env` */
  | "agent"
  /** a boundary agent named like a block of the composition */
  | "block"
  /** something the generated sequence item has, which UVM or the bench uses */
  | "item"
  /** the type of the port `by`, which the item declares below this one */
  | "port-type"
  /** a port `tr`, next to a sequence that says `with {tr.<port> == ...}` */
  | "stepped"
  /** a class of the register model: components, or the bench, have the name */
  | "register"
  /** the clocking block of the generated probe interface */
  | "probe";

export type NameOwner =
  | "sequence" | "vseq" | "test" | "scoreboard" | "agent" | "subenv" | "port" | "register" | "probe";

export interface NameProblem {
  owner: NameOwner;
  name: string;
  why: NameWhy;
  by?: string;
  /** what `by` is, where the environment has the name for it */
  of?: "agent" | "block";
  /** the agent of a sequence or of a port */
  agent?: string;
  /** the key of `register_model` */
  field?: string;
  /** where the name is written, as a path of the document */
  at: (string | number)[];
}

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";
type Entry<T> = { at: number; it: T };
/** the mappings of a list, each with its own index (a half-typed file has others) */
const entries = <T>(v: unknown): Entry<T>[] =>
  (Array.isArray(v) ? v : []).flatMap((it: unknown, at) =>
    it !== null && typeof it === "object" && !Array.isArray(it) ? [{ at, it: it as T }] : []
  );

/** the class of a library (`virtual`: a virtual) sequence cannot have this name. The
 *  names only the test that starts it has are refused too, except UVM's: a sequence
 *  that other sequences start may be called `flush` or `status`. */
export function sequenceMemberBlocker(name: string, virtual = false): string | null {
  return SEQUENCE.has(name) ||
    TEST_OWN.includes(name) ||
    ["type_id", "sequencer_t", "do_item", ...(virtual ? ["p_sequencer"] : [])].includes(name)
    ? nameWhyText({ owner: virtual ? "vseq" : "sequence", name, why: "sequence", at: [] })
    : null;
}

/** a test cannot START a sequence of this name (its class is a component) */
export function startedNameTaken(name: string): boolean {
  return COMPONENT.has(name) || TEST_OWN.includes(name);
}

/** the class of a test cannot have this name */
export function testMemberBlocker(name: string): string | null {
  return COMPONENT.has(name) || ["e", "env_cfg", "factory"].includes(name)
    ? nameWhyText({ owner: "test", name, why: "test", at: [] })
    : null;
}

/** the name the item declares the type of this port by, or null (a plain port) */
function typeName(p: QuvmPort | null | undefined): string | null {
  const has = (v: unknown): boolean => v !== null && typeof v === "object" && Object.keys(v).length > 0;
  return !p
    ? null
    : has((p as { enum?: unknown }).enum)
      ? `${p.name}_e`
      : isText(p.type)
        ? p.type
        : has(p.struct)
          ? `${p.name}_t`
          : null;
}

/** the ports of an agent, in the order its item declares them */
function portsOf(a: QuvmAgent): { side: "outputs" | "inputs" | "inouts"; at: number; port: QuvmPort }[] {
  return (["outputs", "inputs", "inouts"] as const).flatMap((side) =>
    entries<QuvmPort>(a.ports?.[side]).flatMap(({ at, it }) => (isText(it.name) ? [{ side, at, port: it }] : []))
  );
}

function agentNames(config: QuvmConfig, a: QuvmAgent, index: number, compared: Set<string>): NameProblem[] {
  const out: NameProblem[] = [];
  const agent = a.name as string;
  const responder = a.mode === "responder";
  const own = new Set(ITEM_OWN);
  if (!entries((a as { parameters?: unknown }).parameters).length) {
    own.add("type_name").add("get_type_name");
  }
  if (a.seq_item_style !== "field_macros") {
    own.add("do_copy").add("do_compare");
  }
  if (responder && a.respond !== "combinational" && a.respond !== "prefetch") {
    own.add("copy");
  }
  compared.forEach((n) => own.add(n));
  const sequences = entries<{ name?: unknown; kind?: unknown; steps?: unknown }>(sequencesOf(a));
  const dutReset = config.dut?.reset === undefined || config.dut.reset === null ? "rst_n" : config.dut.reset;
  const drives = isText(a.reset_port) ? a.reset_port : dutReset;
  // the agent's own sequences drive the reset it has among its ports, also where the
  // DUT takes none (a combinational one, a selftest or a VIP without `dut:`)
  const reset = config.reset as { external?: unknown } | null | undefined;
  const steps =
    sequences.some((s) => s.it.kind === "incrementing") ||
    (isText(drives) && !yes(reset?.external) &&
      entries<QuvmPort>(a.ports?.inputs).some((p) => p.it.name === drives));
  const ports = portsOf(a);
  ports.forEach(({ side, at, port }) => {
    const name = port.name as string;
    const say = (why: NameWhy, by?: string): void => {
      out.push({ owner: "port", name, why, agent, at: ["agents", index, "ports", side, at], ...(by ? { by } : {}) });
    };
    if (own.has(name)) {
      say("item");
    }
    if (name === "tr" && steps) {
      say("stepped");
    }
    // a field hides the type of its name in the declarations below it; the field
    // macros name the types of the enumerations once more, below all of them
    const below = ports.find(({ port: q, side: s }, i) => {
      if (s === "inouts" || typeName(q) !== name) {
        return false;
      }
      const mine = ports.findIndex((x) => x.port === port);
      return i > mine || (a.seq_item_style === "field_macros" && typeName(q) === `${q.name}_e`);
    });
    if (below) {
      say("port-type", below.port.name);
    }
  });
  for (const { at, it } of sequences) {
    if (!isText(it.name)) {
      continue;
    }
    const where = { agent, at: ["agents", index, "sequences", at] };
    const body = ["random", "incrementing"].includes(String(it.kind ?? "random")) ? ["do_item"] : [];
    if (SEQUENCE.has(it.name) || ["type_id", "sequencer_t", ...body].includes(it.name)) {
      out.push({ owner: "sequence", name: it.name, why: "sequence", ...where });
    }
    if (it.kind === "nested" && Array.isArray(it.steps)) {
      const handles = (it.steps as unknown[]).map((_, i) => `step_${i}`);
      const hit = (it.steps as unknown[]).find((s) => isText(s) && handles.includes(s));
      if (hit !== undefined) {
        out.push({ owner: "sequence", name: String(hit), why: "handle", by: it.name, ...where });
      }
    }
  }
  return out;
}

/**
 * The names of a configuration that a generated class has already for something of
 * its own. Of the names a gesture can write: quick-uvm refuses more (an item `tr`, an
 * interface `dut`, a parameter), and says so itself.
 *
 * Silent about what another file holds (a VIP's agent, a composed block's names);
 * `others`, those files as far as they were read, only say whether there are configuration fields.
 */
export function nameProblems(config: QuvmConfig | null | undefined, others?: Blocks | null): NameProblem[] {
  if (!config || typeof config !== "object") {
    return [];
  }
  const out: NameProblem[] = [];
  const kind = config.kind ?? "bench";
  const composition = isComposition(config);
  const agents = entries<QuvmAgent>(config.agents).filter((a) => isText(a.it.name));
  const here = agents.filter((a) => a.it.from_vip === undefined);
  const boards = entries<QuvmScoreboard>(
    config.analysis && typeof config.analysis === "object" ? config.analysis.scoreboards : undefined
  );
  // the functions of the item that the scoreboard of the bench calls
  const compared = new Map<string, Set<string>>();
  const call = (agent: unknown, names: string[]): void => {
    if (isText(agent)) {
      compared.set(agent, new Set([...(compared.get(agent) ?? []), ...names]));
    }
  };
  if (kind !== "vip") {
    if (!boards.length && !composition) {
      call(agents[0]?.it.name, ["compare", "copy"]); // generated all the same
    }
    for (const { it: sb } of boards) {
      call(isText(sb.monitor) ? sb.monitor : sb.source, isText(sb.monitor) ? ["compare"] : ["compare", "copy"]);
    }
  }
  for (const { at, it } of here) {
    out.push(...agentNames(config, it, at, compared.get(it.name as string) ?? new Set()));
  }
  if (kind === "vip") {
    return out;
  }

  for (const { at, it } of agents) {
    if (it.name === "env") {
      out.push({ owner: "agent", name: "env", why: "agent", at: ["agents", at] });
    }
  }
  const vseqs = entries<{ name?: unknown; body?: unknown }>(config.virtual_sequences).filter((v) => isText(v.it.name));
  for (const { at, it } of vseqs) {
    const name = it.name as string;
    if (SEQUENCE.has(name) || ["type_id", "sequencer_t", "p_sequencer"].includes(name)) {
      out.push({ owner: "vseq", name, why: "sequence", at: ["virtual_sequences", at] });
    }
    const body = entries<{ agent?: unknown; sequence?: unknown }>(it.body);
    const handles = new Set(["p_sequencer", ...body.map((s, i) => `${String(s.it.agent)}_seq${i + 1}`)]);
    if (composition || config.layout === "packaged") {
      handles.add("factory"); // Xcelium's UVM library has one, in another package
    }
    for (const s of body) {
      if (isText(s.it.sequence) && handles.has(s.it.sequence)) {
        out.push({
          owner: "sequence", name: s.it.sequence, why: "handle", by: name,
          at: ["virtual_sequences", at, "body", s.at],
        });
      }
    }
  }

  const sends = agents.filter(({ it: a }) => !no(a.active) && (a.mode !== "responder" || yes(a.proactive)));
  const several = agents.some(
    ({ it: a }) => Number(a.replicas ?? 1) > 1 || entries((a as { instances?: unknown }).instances).length > 0
  );
  for (const { at, it: t } of entries<{ name?: unknown; vseq?: unknown; sequence?: unknown }>(config.tests)) {
    if (!isText(t.name)) {
      continue;
    }
    // the tests of a composition have a base without the variable `factory`
    if (testMemberBlocker(t.name) && !(composition && t.name === "factory")) {
      out.push({ owner: "test", name: t.name, why: "test", at: ["tests", at] });
    }
    const sel = (t.sequence as { name?: unknown } | null | undefined)?.name;
    const started = isText(t.vseq) ? t.vseq : sel;
    if (isText(started) && startedNameTaken(started) && !several && (composition || sends.length > 0)) {
      out.push({
        owner: isText(t.vseq) ? "vseq" : "sequence", name: started, why: "started", by: t.name,
        at: ["tests", at, isText(t.vseq) ? "vseq" : "sequence"],
      });
    }
  }

  const project = config.project?.name;
  // a selftest without a DUT is named after its project
  const dut = isText(config.dut?.name) ? config.dut.name : isText(project) ? project : "";
  const rm = config.register_model as Record<string, unknown> | null | undefined;
  type Whose = Pick<NameProblem, "by" | "of">;
  const itself: Whose = {};
  const taken = new Map<string, Whose>(
    // (of its own members, quick-uvm asks a composition about these two only)
    (composition ? ["env_cfg", "phase"] : ENV_OWN).map((n) => [n, itself])
  );
  // (whether a VIP's agent sends is in its manifest: not counted, so not claimed)
  const surely = sends.filter(({ it: a }) => a.from_vip === undefined);
  if (composition || vseqs.length || (!no(config.auto_virtual_sequences) && surely.length > 1)) {
    taken.set("vsqr", itself).set(`${dut}_virtual_sequencer`, itself);
  }
  taken.set(`${dut}_env_cfg`, itself);
  if (knobView(config, others).fields.size) {
    taken.set(`${dut}_plusargs`, itself); // the reader of the command line
  }
  const analysis = config.analysis as { coverage?: unknown } | null | undefined;
  if (!composition && !several && boards.length && analysis?.coverage === undefined) {
    // the warning that the first scoreboard took the inferred collector away
    taken.set("end_of_elaboration_phase", itself);
  }
  const covered = composition || !config.analysis || !Array.isArray(config.analysis.coverage)
    ? []
    : (config.analysis.coverage as unknown[]).map(coveredAgent);
  if (!several) {
    for (const { it: a } of agents) {
      const n = a.name as string;
      const whose: Whose = { by: n, of: "agent" };
      taken.set(`${n}_agnt`, whose).set(`${n}_agent`, whose).set(`${n}_cfg`, whose);
      if (covered.includes(n)) {
        taken.set(`${n}_cov`, whose).set(`${n}_cov_h`, whose);
      }
    }
  }
  if (entries<{ coverage?: unknown }>(config.probes).some((p) => yes(p.it.coverage))) {
    taken.set("probe_mon", itself).set(`${dut}_probe_monitor`, itself);
  }
  // variables of the environment, which hide a class of the name (not the classes)
  const handles = [...taken.keys()].filter((n) => /^vsqr$|^probe_mon$|_agnt$|_cov_h$/.test(n));
  if (!several && (analysis === undefined || analysis === null)) {
    handles.push("sbd", "cov"); // what quick-uvm adds where nothing is declared
  }
  if (rm && typeof rm === "object") {
    if (yes(rm.coverage)) {
      handles.push("reg_cov_h");
    }
    taken.set("bus_adapter", itself).set(isText(rm.adapter) ? rm.adapter : "reg_adapter", itself);
    if (!no(rm.use_predictor)) {
      taken.set("reg_predictor", itself);
    }
    if (yes(rm.coverage)) {
      taken.set("reg_cov_h", itself).set(`${dut}_reg_cov`, itself);
    }
  }
  const nameOf = (sb: QuvmScoreboard): string => (isText(sb.name) ? sb.name : "sbd");
  for (const { it: sb } of boards) {
    taken.set(`${dut}${composition || boards.length > 1 ? `_${nameOf(sb)}` : ""}_scoreboard`, itself);
  }
  const blocks = composition ? entries<{ name?: unknown }>(config.subenvs).filter((s) => isText(s.it.name)) : [];
  for (const { at, it: s } of blocks) {
    const name = s.name as string;
    const whose = taken.get(name);
    if (whose) {
      out.push({ owner: "subenv", name, why: "environment", at: ["subenvs", at], ...whose });
    }
  }
  for (const { it: s } of blocks) {
    taken.set(s.name as string, { by: s.name as string, of: "block" });
  }
  for (const { at, it: a } of agents) {
    if (blocks.some((b) => b.it.name === a.name)) {
      out.push({ owner: "agent", name: a.name as string, why: "block", at: ["agents", at] });
    }
  }
  if (!several) {
    for (const { at, it: sb } of boards) {
      const whose = taken.get(nameOf(sb));
      if (whose) {
        out.push({
          owner: "scoreboard", name: nameOf(sb), why: "environment", at: ["analysis", "scoreboards", at], ...whose,
        });
      }
    }
  }

  if (rm && typeof rm === "object" && !composition) {
    for (const field of ["block", "adapter", "frontdoor"]) {
      const name = rm[field];
      if (!isText(name)) {
        continue;
      }
      const own =
        field === "adapter"
          ? ["reg2bus", "bus2reg", ...handles]
          : ["e", "factory", ...(field === "frontdoor" ? SEQUENCE : [])];
      const all = ["phase", "env_cfg", "bus_adapter", "reg_predictor", "reg_fd", "reg_model"];
      if (COMPONENT.has(name) || [...all, ...own].includes(name)) {
        out.push({ owner: "register", name, why: "register", field, at: ["register_model", field] });
      }
    }
  }
  // the interface of `real` probes alone has no clocking block
  const probes = composition ? [] : entries<{ name?: unknown; real?: unknown }>(config.probes);
  const clocked = probes.some((p) => !yes(p.it.real));
  for (const { at, it: p } of probes) {
    if (clocked && p.name === "mon_cb") {
      out.push({ owner: "probe", name: "mon_cb", why: "probe", at: ["probes", at] });
    }
  }
  return out;
}

/** a problem an edit ADDS, or null: what the file had before stays editable, and the
 *  same one in another place of the list, or of a renamed agent, is not new */
export function newNameProblem(
  before: QuvmConfig | null | undefined,
  after: QuvmConfig | null | undefined,
  blocks?: Blocks | null
): NameProblem | null {
  const now = nameProblems(after, blocks);
  if (!now.length) {
    return null;
  }
  const key = (p: NameProblem): string =>
    [p.owner, p.why, p.name, p.field ?? "", p.why === "started" || p.why === "handle" ? p.by : ""].join(" ");
  const had = new Map<string, number>();
  for (const p of nameProblems(before, blocks)) {
    had.set(key(p), (had.get(key(p)) ?? 0) + 1);
  }
  return (
    now.find((p) => {
      const left = had.get(key(p)) ?? 0;
      had.set(key(p), left - 1);
      return left <= 0;
    }) ?? null
  );
}

/** the problem in words, for a refusal and for the badge in the diagram */
export function nameWhyText(p: NameProblem): string {
  const it = `"${p.name}"`;
  switch (p.why) {
    case "sequence":
      return `${it} is a name every generated sequence, or the test that starts it, has for something of its own: inside that class it is not the ${p.owner === "vseq" ? "virtual sequence" : "sequence"} — choose another name`;
    case "test":
      return `${it} is a name every test has for something of its own (UVM's \`uvm_component\`, or the generated base test): inside the class it is not the test — choose another name`;
    case "started":
      return `test "${p.by}" cannot start ${it}: every test has a member of that name, so there it is not the ${p.owner === "vseq" ? "virtual sequence" : "sequence"} — give the sequence another name`;
    case "handle":
      return `sequence "${p.by}" cannot start ${it}: the generated class, or the UVM library it imports, has something else of that name — give the sequence another name`;
    case "environment": {
      const what = p.owner === "subenv" ? "a block" : "a scoreboard";
      const whose = p.by ? `${p.of} "${p.by}"` : "something of its own";
      return `${what} cannot be named ${it}: the generated environment has that name for ${whose}`;
    }
    case "block":
      return `an agent cannot be named ${it}: a block of the composition has that name, and \`${p.name}.<port>\` could mean either`;
    case "agent":
      return `an agent cannot be named ${it}: its configuration class would be \`env_cfg\`, which is a variable of the generated environment and tests`;
    case "item":
      return `agent "${p.agent}" cannot have a port ${it}: the generated sequence item has something of its own by that name, which UVM or the bench uses`;
    case "port-type":
      return `port ${it} of agent "${p.agent}" has the name of the type of port "${p.by}", which the generated sequence item declares below it: there the name is the port and not the type`;
    case "stepped":
      return `agent "${p.agent}" cannot have a port ${it} next to a sequence that sets one port of its item: the generated code names the item \`tr\` there`;
    case "register":
      return `register_model.${p.field}: ${it} is a name the generated classes, or UVM's components, have for something of their own, so there it is not the class — choose another name`;
    case "probe":
      return `a probe cannot be named ${it}: it is the clocking block of the generated probe interface`;
  }
}
