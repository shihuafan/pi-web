import type { TextContent, TextSignatureV1, ThinkingContent } from "@earendil-works/pi-ai";
import { isRecord } from "../is-record";

export function responsesItemId(value: unknown, prefix: "msg" | "call" | "fc") {
  return typeof value === "string" && value.startsWith(`${prefix}_`) && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : undefined;
}

export function responsesTextIdentity(value: unknown): TextSignatureV1 | undefined {
  if (!isRecord(value)) return;
  const id = responsesItemId(value.id, "msg");
  if (!id) return;
  const phase = value.phase === "commentary" || value.phase === "final_answer" ? value.phase : undefined;
  return { v: 1, id, phase };
}

export function readResponsesTextIdentity(part: TextContent) {
  if (!part.textSignature) return;
  try { return responsesTextIdentity(JSON.parse(part.textSignature)); } catch { return; }
}

// pi supplies a text block's signed identity at text_end, but its wire ID
// must already be stable for output_item.added and the SSE text deltas.
export function responsesTextIdentities() {
  const seen = new Set<string>();
  const pending: (TextSignatureV1 | undefined)[] = [];
  let read = 0;
  return {
    push(event: unknown) {
      if (!isRecord(event) || (event.type !== "response.output_item.added" && event.type !== "response.output_item.done")) return;
      const item = event.item;
      if (!isRecord(item) || item.type !== "message" || typeof item.id !== "string" || seen.has(item.id)) return;
      seen.add(item.id);
      pending.push(responsesTextIdentity(item));
    },
    next() { if (read < pending.length) return pending[read++]; },
  };
}

export function responsesReasoning(value: unknown) {
  if (!isRecord(value) || value.type !== "reasoning" || typeof value.id !== "string" || !value.id) return;
  const summary = Array.isArray(value.summary) ? value.summary.flatMap((part) =>
    isRecord(part) && part.type === "summary_text" && typeof part.text === "string"
      ? [{ type: "summary_text", text: part.text }] : []) : [];
  const encrypted = typeof value.encrypted_content === "string" && value.encrypted_content;
  return { type: "reasoning" as const, id: value.id, summary, ...(encrypted ? { encrypted_content: encrypted } : {}) };
}

export function readResponsesReasoning(block: ThinkingContent) {
  // Native Responses signatures contain the wire reasoning item. Extract only
  // documented summaries and already encrypted content, never raw reasoning.
  if (!block.thinkingSignature) return;
  try { return responsesReasoning(JSON.parse(block.thinkingSignature)); } catch { return; }
}
