import { tracing } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import type { InteractionResult } from "./gemini";

type Identity = Record<string, string>;
const context = new AsyncLocalStorage<Identity>();

export async function traceAgent<T>(name: string, instance: string, conversation: string | undefined, operation: string, fn: () => Promise<T>): Promise<T> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("wsm:" + instance));
  const id = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const identity = { "gen_ai.agent.name": name, "gen_ai.agent.id": id, "gen_ai.conversation.id": conversation ?? id };
  return context.run(identity, () => tracing.enterSpan("invoke_agent " + name, async span => {
    span.setAttributes({ ...identity, "gen_ai.operation.name": "invoke_agent", "wsm.operation": operation });
    try { const result = await fn(); span.setAttribute("wsm.status", "complete"); return result; }
    catch (error) { span.setAttribute("error.type", error instanceof Error ? error.name : "Error"); span.setAttribute("wsm.status", "error"); throw error; }
  }));
}
export function traceTool<T>(name: string, fn: () => Promise<T>): Promise<T> {
  return tracing.enterSpan("execute_tool " + name, async span => {
    span.setAttributes({ ...context.getStore(), "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": name });
    try { return await fn(); }
    catch (error) { span.setAttribute("error.type", error instanceof Error ? error.name : "Error"); throw error; }
  });
}
export function traceModel(model: string, fn: () => Promise<InteractionResult>): Promise<InteractionResult> {
  return tracing.enterSpan("chat " + model, async span => {
    span.setAttributes({ ...context.getStore(), "gen_ai.operation.name": "chat", "gen_ai.provider.name": "gcp.gemini", "gen_ai.request.model": model });
    try {
      const result = await fn();
      span.setAttribute("gen_ai.response.model", model);
      if (result.id) span.setAttribute("gen_ai.response.id", result.id);
      if (result.usage.inputTokens !== null) span.setAttribute("gen_ai.usage.input_tokens", result.usage.inputTokens);
      if (result.usage.outputTokens !== null) span.setAttribute("gen_ai.usage.output_tokens", result.usage.outputTokens);
      if (result.usage.thoughtTokens !== null) span.setAttribute("gen_ai.usage.reasoning.output_tokens", result.usage.thoughtTokens);
      span.setAttribute("wsm.status", result.status);
      return result;
    } catch (error) { span.setAttribute("error.type", error instanceof Error ? error.name : "Error"); throw error; }
  });
}
