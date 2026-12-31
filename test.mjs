import assert from "node:assert/strict";
import { loadKernel, optimizeNetlistWasm } from "./mcp_server.mjs";

const k = await loadKernel();
assert.equal(typeof k.esyn_select_optimal_cell, "function");
const sel = Number(k.esyn_select_optimal_cell(2n, 0n, 12.0, 45.0, 3500.0, 250.0, 1n, 17.39, 198.5));
assert.equal((sel >> 8) - 4, 1);
assert.equal((sel & 255) - 4, 1);

const sampleV = `
module test_blk (a, b, y);
  input a, b; output y; wire n1;
  NAND2_X4 U1 (.A1(a), .A2(b), .ZN(n1));
  INV_X4   U2 (.A(n1), .ZN(y));
endmodule
`;
const res = await optimizeNetlistWasm({ verilog: sampleV, multi_vt: true, tool: "dc" });
assert.equal(res.ok, true);
assert.equal(res.gates_evaluated, 2);
assert.ok(res.swaps_count >= 1, "expected at least 1 ECO swap");
assert.ok(res.leakage_reduction_pct > 50, `expected >50% multi-vt drop, got ${res.leakage_reduction_pct}`);
assert.ok(res.eco_tcl.includes("size_cell"), "expected DC size_cell ECO command");
console.log(JSON.stringify({ pass: true, swaps: res.swaps_count, leak_drop_pct: res.leakage_reduction_pct }));
