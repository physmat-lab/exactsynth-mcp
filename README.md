# `@physmatlab/exactsynth-mcp` — Air-Gapped Local Silicon PPA & Multi-Vt ECO MCP Server

100% local, zero-upload stdio MCP server powered by a **4.3 KB zero-import WebAssembly** NLDM sizing & DRC guard kernel (`exactsynth_core.wasm`).

- **Zero netlist upload**: runs completely air-gapped inside your local machine or corporate Linux server.
- **3 MCP Tools**:
  1. `exactsynth_eval_cell_nldm` — evaluate 2D NLDM delay/slew/leakage & DRC-safe Multi-Vt cell choice.
  2. `exactsynth_audit_netlist` — audit gate-level Verilog leakage reduction with zero DRC regression.
  3. `exactsynth_generate_eco_tcl` — emit zero-topology-change `size_cell` (DC/PT), `ecoChangeCell` (Innovus), or `replace_cell` (OpenROAD/OpenSTA) ECO scripts.

## Quickstart

```bash
npm test
node mcp_server.mjs
```

### Claude Code / Cursor MCP Config

```json
{
  "mcpServers": {
    "exactsynth": {
      "command": "node",
      "args": ["/path/to/exactsynth-mcp/mcp_server.mjs"]
    }
  }
}
```

For full multi-module Liberty (`.lib`) Multi-Vt stacking, 369 KB native Linux/Windows binaries, and unlimited-concurrency `--daemon-json` AI-for-EDA loops (`33+ evals/s/core`), visit: https://physmatlab.com/exactsynth.html
