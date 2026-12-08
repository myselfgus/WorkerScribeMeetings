import fs from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers" || specifier === "cloudflare:workflows" || specifier === "agents") {
      return {
        url: `data:text/javascript,${encodeURIComponent(
          specifier === "cloudflare:workflows"
            ? `export class NonRetryableError extends Error { constructor(m){ super(m); this.name="NonRetryableError"; } }`
            : specifier === "cloudflare:workers"
              ? `export class WorkerEntrypoint { constructor(ctx, env){ this.ctx=ctx; this.env=env; } }
                 export class WorkflowEntrypoint { constructor(ctx, env){ this.ctx=ctx; this.env=env; } }
                 export const tracing = { enterSpan: async (_n, fn) => fn({ setAttributes(){}, setAttribute(){} }) };`
              : `export class Agent { constructor(ctx, env){ this.ctx=ctx; this.env=env; this.name="test"; } }
                 export async function getAgentByName(ns, name){ return ns.getByName(name); }`,
        )}`,
        shortCircuit: true,
      };
    }

    if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      const candidate = path.resolve(parentDir, specifier);
      if (fs.existsSync(candidate + ".ts")) {
        return { url: pathToFileURL(candidate + ".ts").href, shortCircuit: true };
      }
      if (fs.existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".md")) {
      const content = fs.readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: `export default ${JSON.stringify(content)};`,
        shortCircuit: true,
      };
    }
    if (url.startsWith("file:") && url.endsWith(".json")) {
      const content = fs.readFileSync(fileURLToPath(url), "utf8");
      return {
        format: "module",
        source: `export default ${content};`,
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});
