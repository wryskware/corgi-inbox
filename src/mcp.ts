//! The stdio MCP transport for Whistle's card tools.
import { once } from "node:events";
import { createInterface } from "node:readline";
import { callTool, tools, type RunWhistle } from "../mod/hooks/whistle";
import { runCardCommand } from "./ask";
import { CardStore } from "./cards";
import type { CorgiRunner } from "./corgi";
import { stateDir } from "./paths";
import { version } from "../package.json";

/** Use the CLI's command handler, isolating its stdin and output from the provider's JSON stream. */
export function cardRunner(corgi: CorgiRunner): RunWhistle {
  const store = new CardStore(stateDir());
  return async ([cmd, ...args], stdin) => {
    let out = "", err = "";
    try {
      const code = await runCardCommand(cmd, args, {
        env: process.env, cwd: process.cwd(), corgi, store,
        stdin: async () => stdin ?? "",
        out: text => { out += text; },
        err: text => { err += text; },
      });
      return code === 0 ? { ok: true, out: out.trim() } : { ok: false, error: err.trim() || out.trim() || `whistle exited ${code}` };
    } catch (cause) {
      return { ok: false, error: `whistle: ${cause instanceof Error ? cause.message : String(cause)}` };
    }
  };
}

const versions = ["2025-11-25", "2025-06-18", "2024-11-05"];
const object = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const failure = (id: string | number | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });

/** The CLI checks required fields and card rules. Reject mistyped JSON before the argv builders omit it. */
function argumentError(properties: Record<string, { type: string }>, input: Record<string, unknown>) {
  for (const [key, { type }] of Object.entries(properties)) {
    if (!Object.hasOwn(input, key)) continue;
    const value = input[key];
    if (type === "array") {
      if (!Array.isArray(value) || !value.every(item => typeof item === "string")) return `${key} must be an array of strings`;
    } else if (typeof value !== type) return `${key} must be a ${type}`;
  }
}

async function response(line: string, run: RunWhistle) {
  let req: unknown;
  try {
    req = JSON.parse(line);
  } catch {
    return failure(null, -32700, "Parse error");
  }
  if (!object(req) || req.jsonrpc !== "2.0" || typeof req.method !== "string") return failure(null, -32600, "Invalid Request");
  const { id, method, params } = req;
  if (id === undefined) return; // Notifications never run card commands or receive responses.
  if (typeof id !== "string" && typeof id !== "number") return failure(null, -32600, "Invalid request id");

  let result;
  switch (method) {
    case "initialize": {
      if (!object(params) || typeof params.protocolVersion !== "string") return failure(id, -32602, "Expected protocolVersion");
      const protocolVersion = versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0];
      result = { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "whistle", version } };
      break;
    }
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = { tools };
      break;
    case "tools/call": {
      if (!object(params) || typeof params.name !== "string") return failure(id, -32602, "Expected tool name");
      const tool = tools.find(t => t.name === params.name);
      if (!tool) return failure(id, -32602, `Unknown tool: ${params.name}`);
      const input = params.arguments === undefined ? {} : params.arguments;
      if (!object(input)) return failure(id, -32602, "Expected tool arguments to be an object");
      const error = argumentError(tool.inputSchema.properties, input);
      const ran = error ? { ok: false as const, error } : await callTool(run, tool.name, input);
      result = { content: [{ type: "text", text: ran.ok ? ran.out : ran.error }], isError: !ran.ok };
      break;
    }
    default:
      return failure(id, -32601, "Method not found");
  }
  return { jsonrpc: "2.0", id, result };
}

export async function serveMcp(corgi: CorgiRunner) {
  const run = cardRunner(corgi);
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const reply = await response(line, run);
    if (reply && !process.stdout.write(JSON.stringify(reply) + "\n")) await once(process.stdout, "drain");
  }
}
