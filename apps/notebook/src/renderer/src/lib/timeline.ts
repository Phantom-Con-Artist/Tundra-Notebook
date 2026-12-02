/** Ported from Odrie (src/lib/timeline.ts), the owner's project. Folds agent events into a turn's ordered timeline of text and work. Pure. */
import type { AgentEvent, AgentTurn, ThoughtItem, ToolItem, TurnBlock, WorkItem } from "@shared/agent";

const THOUGHT_CAP = 8000;

function workItems(blocks: TurnBlock[]): { before: TurnBlock[]; items: WorkItem[] } {
  const last = blocks.at(-1);
  return last?.kind === "work" ? { before: blocks.slice(0, -1), items: last.items } : { before: blocks, items: [] };
}

const closeThought = (i: WorkItem, at: number): WorkItem => (i.kind === "thought" && i.endedAt === undefined ? { ...i, endedAt: at } : i);

/** Any event that is not thinking ends an open thought. */
function closeThoughts(blocks: TurnBlock[], at: number): TurnBlock[] {
  const last = blocks.at(-1);
  if (last?.kind !== "work" || !last.items.some((i) => i.kind === "thought" && i.endedAt === undefined)) return blocks;
  return [...blocks.slice(0, -1), { kind: "work", items: last.items.map((i) => closeThought(i, at)) }];
}

function push(blocks: TurnBlock[], item: WorkItem): TurnBlock[] {
  const { before, items } = workItems(blocks);
  return [...before, { kind: "work", items: [...items, item] }];
}

function appendText(blocks: TurnBlock[], text: string): TurnBlock[] {
  const last = blocks.at(-1);
  if (last?.kind === "text") return [...blocks.slice(0, -1), { kind: "text", text: last.text + text }];
  // whitespace alone never opens a block (it would split one work group in two)
  return text.trim() ? [...blocks, { kind: "text", text: text.replace(/^\n+/, "") }] : blocks;
}

type ToolMatch = (t: ToolItem) => boolean;

/** Position of a running tool: the newest match, or the oldest when asked. */
function findRunning(blocks: TurnBlock[], match: ToolMatch, oldest = false): [number, number] | null {
  let found: [number, number] | null = null;
  for (let b = 0; b < blocks.length; b++) {
    const block = blocks[b];
    if (block.kind !== "work") continue;
    for (let i = 0; i < block.items.length; i++) {
      const it = block.items[i];
      if (it.kind === "tool" && it.status === "running" && match(it)) {
        found = [b, i];
        if (oldest) return found;
      }
    }
  }
  return found;
}

function replaceAt(blocks: TurnBlock[], [b, i]: [number, number], change: (t: ToolItem) => ToolItem): TurnBlock[] {
  return blocks.map((block, bi) =>
    bi === b && block.kind === "work"
      ? { kind: "work", items: block.items.map((it, ii) => (ii === i ? change(it as ToolItem) : it)) }
      : block
  );
}

/** The running row a repeated call refers to (same agent, same id). */
export function runningCall(blocks: TurnBlock[], agentId: string, toolId?: string | null): [number, number] | null {
  return toolId ? findRunning(blocks, (t) => t.toolId === toolId && t.agentId === agentId) : null;
}

function matchResult(blocks: TurnBlock[], agentId: string, name: string, toolId?: string | null): [number, number] | null {
  if (toolId) {
    const byId = runningCall(blocks, agentId, toolId);
    if (byId) return byId;
  }
  // an id that matches nothing belongs to a call we never saw; only rows
  // without an id of their own may take it
  const open: ToolMatch = (t) => t.agentId === agentId && (!toolId || !t.toolId);
  const named = findRunning(blocks, (t) => open(t) && t.name === name);
  return named ?? (name === "tool" ? findRunning(blocks, open, true) : null);
}

function settle(blocks: TurnBlock[], at: number, ok: boolean): TurnBlock[] {
  return blocks.map((b) =>
    b.kind === "text"
      ? b
      : {
          kind: "work",
          items: b.items.map((i): WorkItem =>
            i.kind === "tool" && i.status === "running" ? { ...i, status: ok ? "done" : "stopped", endedAt: at } : closeThought(i, at)
          ),
        }
  );
}

export function foldBlocks(blocks: TurnBlock[], ev: AgentEvent, now: number): TurnBlock[] {
  const id = (kind: string) => `${kind}-${blocks.reduce((k, b) => k + (b.kind === "work" ? b.items.length : 1), 0)}`;
  switch (ev.type) {
    case "thinking": {
      const { before, items } = workItems(blocks);
      const last = items.at(-1);
      const open = last?.kind === "thought" && last.endedAt === undefined && last.agentId === ev.agent_id ? last : null;
      if (ev.duration_ms != null) {
        // arrived whole, with its own duration
        const t: ThoughtItem = { kind: "thought", id: id("th"), agentId: ev.agent_id, text: ev.text, startedAt: now - ev.duration_ms, endedAt: now };
        return push(closeThoughts(blocks, now), t);
      }
      if (open) {
        if (!ev.text) return blocks;
        const next: ThoughtItem = { ...open, text: (open.text + ev.text).slice(0, THOUGHT_CAP) };
        return [...before, { kind: "work", items: [...items.slice(0, -1), next] }];
      }
      return push(closeThoughts(blocks, now), { kind: "thought", id: id("th"), agentId: ev.agent_id, text: ev.text, startedAt: now });
    }
    case "tool_call": {
      const closed = closeThoughts(blocks, now);
      const again = runningCall(closed, ev.agent_id, ev.tool_id);
      if (again)
        return replaceAt(closed, again, (t) => ({
          ...t,
          target: ev.target || t.target,
          input: ev.input ?? t.input,
          description: ev.description ?? t.description,
        }));
      return push(closed, {
        kind: "tool",
        id: id("t"),
        agentId: ev.agent_id,
        toolId: ev.tool_id ?? undefined,
        name: ev.name,
        target: ev.target || undefined,
        input: ev.input ?? undefined,
        description: ev.description ?? undefined,
        status: "running",
        startedAt: now,
      });
    }
    case "tool_result": {
      const closed = closeThoughts(blocks, now);
      const hit = matchResult(closed, ev.agent_id, ev.name, ev.tool_id);
      const status = ev.is_error ? "error" : "done";
      if (hit)
        return replaceAt(closed, hit, (t) => ({
          ...t,
          status,
          output: ev.output ?? undefined,
          startedAt: ev.duration_ms != null ? now - ev.duration_ms : t.startedAt,
          endedAt: now,
        }));
      // a result nothing asked for: only worth a row when it can say what it was
      if (ev.name === "tool" && !ev.is_error) return closed;
      return push(closed, {
        kind: "tool",
        id: id("t"),
        agentId: ev.agent_id,
        toolId: ev.tool_id ?? undefined,
        name: ev.name,
        output: ev.output ?? undefined,
        status,
        startedAt: now - (ev.duration_ms ?? 0),
        endedAt: now,
      });
    }
    case "notice":
      return push(closeThoughts(blocks, now), { kind: "note", id: id("n"), text: ev.message });
    case "error":
      return push(closeThoughts(blocks, now), { kind: "note", id: id("n"), text: ev.message, isError: true });
    case "text_delta":
      return appendText(ev.text.trim() ? closeThoughts(blocks, now) : blocks, ev.text);
    case "finished": {
      const done = settle(blocks, now, ev.exit_code === 0 && !ev.cancelled);
      return done.some((b) => b.kind === "text") ? done : appendText(done, ev.final_text);
    }
    default:
      return blocks;
  }
}

/** How a run ended. Stopping is the user's choice, so it outranks errors the agent reports as it is killed. */
export function outcomeOf(
  status: AgentTurn["status"],
  ev: Extract<AgentEvent, { type: "finished" }>
): "done" | "error" | "stopped" {
  if (ev.cancelled) return "stopped";
  return ev.exit_code === 0 && status !== "error" ? "done" : "error";
}

/** A timeline small enough to save: newest work kept, outputs shortened. */
export function trimBlocks(blocks: TurnBlock[], maxItems: number, maxOutput: number): TurnBlock[] {
  let room = maxItems;
  const mark = "… [truncated]";
  const cut = (s: string | undefined) => (s && s.length > maxOutput ? `${s.slice(0, maxOutput).replace(/\n?… \[truncated\]$/, "")}\n${mark}` : s);
  const out: TurnBlock[] = [];
  for (const b of [...blocks].reverse()) {
    if (b.kind === "text") out.push(b);
    else if (room > 0) {
      const kept = b.items.slice(-room);
      room -= kept.length;
      out.push({ kind: "work", items: kept.map((i) => (i.kind === "tool" ? { ...i, output: cut(i.output), changes: i.changes?.slice(0, 40).map((c) => ({ ...c, before: c.before.slice(0, 8000), after: c.after.slice(0, 8000) })) } : i)) });
    }
  }
  return out.reverse();
}

/** A run that died with the app: nothing in it is still running. */
export const interruptBlocks = (blocks: TurnBlock[], at: number, note: string, id: string): TurnBlock[] =>
  push(settle(blocks, at, false), { kind: "note", id, text: note });
