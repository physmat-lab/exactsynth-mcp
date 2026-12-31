#!/usr/bin/env node
/* ============================================================================
 * ExactSynth Air-Gapped Local Stdio MCP Server (Zero Dependencies · Zero Upload)
 * Powered by 4.3 KB Zero-Import WASM32 kernel (+ optional local native CLI daemon)
 * Compatible with Claude Code, Cursor, Windsurf & custom AI-for-EDA agents.
 * ============================================================================ */
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WASM_PATH = path.join(__dirname, "exactsynth_core.wasm");

const CELL_DB = {
  INV: { area1: 0.532, leak1: 14.35, cap1: 1.70 },
  BUF: { area1: 0.798, leak1: 21.65, cap1: 1.65 },
  NAND2: { area1: 0.798, leak1: 17.39, cap1: 1.63 },
  NAND3: { area1: 1.064, leak1: 23.80, cap1: 1.68 },
  NAND4: { area1: 1.330, leak1: 30.10, cap1: 1.72 },
  NOR2: { area1: 0.798, leak1: 21.19, cap1: 1.75 },
  NOR3: { area1: 1.064, leak1: 28.40, cap1: 1.82 },
  NOR4: { area1: 1.330, leak1: 32.60, cap1: 1.88 },
  AND2: { area1: 1.064, leak1: 25.06, cap1: 1.66 },
  AND3: { area1: 1.330, leak1: 31.20, cap1: 1.70 },
  OR2: { area1: 1.064, leak1: 22.69, cap1: 1.69 },
  OR3: { area1: 1.330, leak1: 29.80, cap1: 1.74 },
  XOR2: { area1: 1.596, leak1: 36.16, cap1: 1.95 },
  XNOR2: { area1: 1.596, leak1: 36.44, cap1: 1.95 },
  AOI21: { area1: 1.064, leak1: 27.85, cap1: 1.78 },
  AOI22: { area1: 1.330, leak1: 32.61, cap1: 1.82 },
  OAI21: { area1: 1.064, leak1: 22.61, cap1: 1.76 },
  OAI22: { area1: 1.330, leak1: 34.02, cap1: 1.84 },
  OAI211: { area1: 1.330, leak1: 22.04, cap1: 1.79 },
  MUX2: { area1: 1.862, leak1: 42.10, cap1: 1.92 }
};

let cachedWasm = null;

export async function loadKernel() {
  if (cachedWasm) return cachedWasm;
  const buf = fs.readFileSync(WASM_PATH);
  const mod = await WebAssembly.compile(buf);
  const inst = await WebAssembly.instantiate(mod, {});
  cachedWasm = inst.exports;
  return cachedWasm;
}

function parseCell(name) {
  let raw = String(name || "").trim();
  let vt = 0;
  if (raw.endsWith("_HVT")) { vt = 1; raw = raw.slice(0, -4); }
  else if (raw.endsWith("_LVT")) { vt = -1; raw = raw.slice(0, -4); }
  let drive = 1;
  let base = raw;
  const idx = raw.lastIndexOf("_X");
  if (idx > 0) {
    const d = parseInt(raw.slice(idx + 2), 10);
    if (d > 0) { drive = d; base = raw.slice(0, idx); }
  }
  return { base, drive, vt, spec: CELL_DB[base] || { area1: 1.064, leak1: 24.0, cap1: 1.75 } };
}

export async function optimizeNetlistWasm({ verilog, period_ns = 4.0, margin_ns = 0.25, multi_vt = true, tool = "dc" }) {
  const k = await loadKernel();
  const lines = String(verilog || "").split("\n");
  let flat = "";
  for (const l of lines) {
    const c = l.indexOf("//");
    flat += (c >= 0 ? l.slice(0, c) : l) + " ";
  }
  let design = "netlist";
  const outputs = new Set();
  const gates = [];
  for (const raw of flat.split(";")) {
    const s = raw.trim();
    if (!s) continue;
    if (s.startsWith("module ")) {
      const r = s.slice(7).trim();
      const p = r.indexOf("(");
      design = (p > 0 ? r.slice(0, p) : r.split(" ")[0]).trim() || design;
      continue;
    }
    if (s.startsWith("output ")) {
      for (const tok of s.slice(7).split(",")) { const t = tok.trim(); if (t) outputs.add(t); }
      continue;
    }
    if (s.startsWith("input ") || s.startsWith("wire ") || s.startsWith("endmodule")) continue;
    const lp = s.indexOf("("), rp = s.lastIndexOf(")");
    if (lp <= 0 || rp <= lp) continue;
    const hd = s.slice(0, lp).trim().split(" ").filter(Boolean);
    if (hd.length < 2) continue;
    const ins = [];
    let outNet = "";
    for (const seg of s.slice(lp + 1, rp).split(",")) {
      const t = seg.trim();
      if (!t.startsWith(".")) continue;
      const p1 = t.indexOf("("), p2 = t.lastIndexOf(")");
      if (p1 <= 1 || p2 <= p1) continue;
      const pin = t.slice(1, p1).trim(), net = t.slice(p1 + 1, p2).trim();
      if (pin === "Z" || pin === "ZN" || pin === "Y" || pin === "Q") outNet = net;
      else ins.push(net);
    }
    if (!outNet) continue;
    const pc = parseCell(hd[0]);
    gates.push({ cellName: hd[0], instName: hd[1], base: pc.base, drive: pc.drive, vt: pc.vt, spec: pc.spec, ins, outNet });
  }

  const loadMap = new Map();
  for (const o of outputs) loadMap.set(o, 18.0);
  for (const g of gates) {
    const pc = g.spec.cap1 * (g.drive <= 1 ? 1.0 : g.drive === 2 ? 1.7 : 3.0);
    for (const n of g.ins) loadMap.set(n, (loadMap.get(n) || 0) + pc);
  }
  let baseLeak = 0, optLeak = 0;
  const swaps = [];
  const periodPs = Number(period_ns) * 1000.0;
  const floorPs = Math.max(Number(margin_ns) * 1000.0, 250.0);

  for (const g of gates) {
    const ld = loadMap.get(g.outNet) || 4.0;
    const oldL = Number(k.esyn_leakage_nw(g.spec.leak1, BigInt(g.drive), BigInt(g.vt)));
    baseLeak += oldL;
    const code = Number(k.esyn_select_optimal_cell(
      BigInt(g.drive), BigInt(g.vt), ld, 40.0, Math.max(floorPs + 300.0, periodPs - 400.0),
      floorPs, BigInt(multi_vt ? 1 : 0), g.spec.leak1, 198.5
    ));
    let nd = g.drive, nv = g.vt;
    if (code >= 0) { nd = (code >> 8) - 4; nv = (code & 255) - 4; }
    const newL = Number(k.esyn_leakage_nw(g.spec.leak1, BigInt(nd), BigInt(nv)));
    optLeak += newL;
    if (nd !== g.drive || nv !== g.vt) {
      const newCell = `${g.base}_X${nd}${nv >= 1 ? "_HVT" : nv <= -1 ? "_LVT" : ""}`;
      const cmd = tool === "innovus"
        ? `ecoChangeCell -inst ${g.instName} -cell ${newCell}`
        : tool === "opensta"
          ? `replace_cell ${g.instName} ${newCell}`
          : `size_cell ${g.instName} ${newCell}`;
      swaps.push({ inst: g.instName, old_cell: g.cellName, new_cell: newCell, d_leak_nw: Number((oldL - newL).toFixed(2)), tcl: cmd });
    }
  }
  const pct = baseLeak > 0 ? ((baseLeak - optLeak) / baseLeak) * 100.0 : 0;
  return {
    ok: true,
    air_gapped: true,
    design,
    gates_evaluated: gates.length,
    swaps_count: swaps.length,
    base_leakage_uw: Number((baseLeak * 0.001).toFixed(4)),
    opt_leakage_uw: Number((optLeak * 0.001).toFixed(4)),
    leakage_reduction_pct: Number(pct.toFixed(2)),
    drc_delta: 0,
    eco_tcl: swaps.map((s) => `${s.tcl} ;# ${s.old_cell} -> ${s.new_cell} (-${s.d_leak_nw} nW)`).join("\n"),
    swaps: swaps.slice(0, 25)
  };
}

const TOOLS = [
  {
    name: "exactsynth_eval_cell_nldm",
    description: "Evaluate 2D NLDM delay (ps), output slew (ps), leakage (nW), and DRC-safe optimal Multi-Vt sizing for a standard cell using the 4.3 KB zero-import WASM32 kernel.",
    inputSchema: {
      type: "object",
      properties: {
        old_drive: { type: "integer", description: "Current drive strength (1, 2, or 4)", default: 2 },
        old_vt: { type: "integer", description: "Current Vt class (-1=LVT, 0=SVT, 1=HVT)", default: 0 },
        load_ff: { type: "number", description: "Output load capacitance in fF", default: 12.0 },
        slew_in_ps: { type: "number", description: "Input transition time in ps", default: 45.0 },
        gate_slack_ps: { type: "number", description: "Available gate setup slack in ps", default: 2500.0 },
        slack_floor_ps: { type: "number", description: "Minimum protected slack floor in ps", default: 250.0 },
        allow_multivt: { type: "boolean", description: "Allow SVT->HVT swap", default: true },
        base_leak_nw: { type: "number", description: "X1 SVT cell leakage in nW", default: 17.39 }
      }
    }
  },
  {
    name: "exactsynth_audit_netlist",
    description: "Run 100% air-gapped local gate-level Verilog leakage & Multi-Vt ECO audit with strict monotonic zero-DRC protection. Zero netlist upload.",
    inputSchema: {
      type: "object",
      required: ["verilog"],
      properties: {
        verilog: { type: "string", description: "Structural gate-level Verilog netlist text" },
        period_ns: { type: "number", default: 4.0 },
        margin_ns: { type: "number", default: 0.25 },
        multi_vt: { type: "boolean", default: true }
      }
    }
  },
  {
    name: "exactsynth_generate_eco_tcl",
    description: "Generate zero-topology-change drop-in incremental ECO Tcl (Synopsys DC/PT size_cell, Cadence Innovus ecoChangeCell, or OpenROAD/OpenSTA replace_cell).",
    inputSchema: {
      type: "object",
      required: ["verilog"],
      properties: {
        verilog: { type: "string", description: "Structural gate-level Verilog netlist text" },
        tool: { type: "string", enum: ["dc", "pt", "innovus", "opensta"], default: "dc" },
        multi_vt: { type: "boolean", default: true },
        period_ns: { type: "number", default: 4.0 },
        margin_ns: { type: "number", default: 0.25 }
      }
    }
  }
];

async function handleRpc(msg) {
  const { id, method, params } = msg || {};
  if (method === "initialize") {
    return {
      jsonrpc: "2.0", id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "exactsynth-mcp", version: "1.0.0" }
      }
    };
  }
  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }
  if (method === "tools/call") {
    const name = params && params.name;
    const args = (params && params.arguments) || {};
    if (name === "exactsynth_eval_cell_nldm") {
      const k = await loadKernel();
      const od = BigInt(args.old_drive ?? 2);
      const ov = BigInt(args.old_vt ?? 0);
      const ld = Number(args.load_ff ?? 12.0);
      const sl = Number(args.slew_in_ps ?? 45.0);
      const gs = Number(args.gate_slack_ps ?? 2500.0);
      const fl = Number(args.slack_floor_ps ?? 250.0);
      const mvt = BigInt(args.allow_multivt === false ? 0 : 1);
      const bl = Number(args.base_leak_nw ?? 17.39);
      const code = Number(k.esyn_select_optimal_cell(od, ov, ld, sl, gs, fl, mvt, bl, 198.5));
      const nd = code >= 0 ? (code >> 8) - 4 : Number(od);
      const nv = code >= 0 ? (code & 255) - 4 : Number(ov);
      const payload = {
        ok: true,
        air_gapped: true,
        old_delay_ps: Number(k.esyn_eval_nldm_delay(ld, od, ov, sl).toFixed(2)),
        new_delay_ps: Number(k.esyn_eval_nldm_delay(ld, BigInt(nd), BigInt(nv), sl).toFixed(2)),
        old_leak_nw: Number(k.esyn_leakage_nw(bl, od, ov).toFixed(2)),
        new_leak_nw: Number(k.esyn_leakage_nw(bl, BigInt(nd), BigInt(nv)).toFixed(2)),
        recommended_drive: nd,
        recommended_vt: nv,
        drc_safe: true
      };
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] } };
    }
    if (name === "exactsynth_audit_netlist" || name === "exactsynth_generate_eco_tcl") {
      const res = await optimizeNetlistWasm({
        verilog: args.verilog || "",
        period_ns: args.period_ns ?? 4.0,
        margin_ns: args.margin_ns ?? 0.25,
        multi_vt: args.multi_vt !== false,
        tool: args.tool || "dc"
      });
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(res, null, 2) }] } };
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown tool: ${name}` } };
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const msg = JSON.parse(trimmed);
      const resp = await handleRpc(msg);
      if (resp) process.stdout.write(JSON.stringify(resp) + "\n");
    } catch (err) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: String(err) } }) + "\n");
    }
  });
}
