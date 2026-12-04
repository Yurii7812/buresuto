// MCP(Model Context Protocol)の受け答え(JSON-RPC 2.0)。Streamable HTTP の POST 1 回 = この関数 1 回。
// 状態を持たない(セッションなし)。道具の中身は aitools.ts、実際に動かすのは画面の側(Vault を持っているので)。
import { AI_INSTRUCTIONS, AI_TOOLS } from "./aitools";

export const MCP_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
export type ToolExec = (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;

/** 受け取った JSON(1 つか配列)に答える。通知だけなら null(HTTP 202) */
export async function handleMcp(body: unknown, exec: ToolExec, version: string): Promise<unknown | null> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((b) => one(b as Rpc, exec, version)))).filter((x) => x !== null);
    return out.length ? out : null;
  }
  return one(body as Rpc, exec, version);
}

const err = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function one(m: Rpc, exec: ToolExec, version: string): Promise<unknown | null> {
  if (!m || typeof m !== "object" || typeof m.method !== "string") return err(m?.id, -32600, "Invalid Request");
  const isNote = m.id === undefined || m.id === null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
  switch (m.method) {
    case "initialize": {
      const want = String(m.params?.protocolVersion ?? "");
      return ok({
        protocolVersion: MCP_VERSIONS.includes(want) ? want : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "buresuto", title: "BURESUTO", version },
        instructions: AI_INSTRUCTIONS,
      });
    }
    case "ping":
      return isNote ? null : ok({});
    case "tools/list":
      return ok({
        tools: AI_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: !!t.readOnly, destructiveHint: t.name === "delete_items" },
          ...(t._meta ? { _meta: t._meta } : {}),
        })),
      });
    case "tools/call": {
      const name = String(m.params?.name ?? "");
      if (!AI_TOOLS.some((t) => t.name === name)) return err(m.id, -32602, `Unknown tool: ${name}`);
      const args = (m.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const r = await exec(name, args);
        return ok({ content: [{ type: "text", text: r.text }], isError: !!r.isError });
      } catch (e) {
        return ok({ content: [{ type: "text", text: (e as Error).message }], isError: true });
      }
    }
    case "resources/list":
      return ok({ resources: [] });
    case "prompts/list":
      return ok({ prompts: [] });
  }
  if (isNote) return null; // notifications/initialized など
  return err(m.id, -32601, `Method not found: ${m.method}`);
}
