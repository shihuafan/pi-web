import { isApiRequestAllowed } from "../request-security";
import { isValidWebSessionToken, isWebPasswordEnabled } from "../web-auth";
import { readModelApiBody } from "./handler";
import { ModelApiError } from "./request";
import { createModelApiKey, deleteModelApiKey, readModelApiSettings, setModelApiModel } from "./settings-store";
import type { ModelApiCatalogItem } from "./settings-types";

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export function createModelApiAdmin(getModels: (signal: AbortSignal) => Promise<ModelApiCatalogItem[]>) {
  return async function admin(request: Request, sessionToken: string | undefined) {
    if (!isApiRequestAllowed(request)) return reply({ error: "Untrusted request" }, 403);
    if (!isWebPasswordEnabled()) return reply({ reason: "password_required", error: "Configure PI_WEB_PASSWORD to manage the model API in the browser" }, 403);
    if (!isValidWebSessionToken(sessionToken)) return reply({ error: "Sign in to Pi Web first" }, 401);

    try {
      if (request.method === "GET") {
        return new URL(request.url).searchParams.get("catalog") === "1"
          ? reply({ models: await getModels(request.signal) }) : reply(readModelApiSettings());
      }
      const body = await readModelApiBody(request, 8192);
      if (request.method === "PUT") {
        const edit = typeof body.alias === "string" && body.allowed === undefined ? { alias: body.alias }
          : typeof body.allowed === "boolean" && body.alias === undefined ? { allowed: body.allowed } : null;
        if (typeof body.id !== "string" || !body.id || typeof body.model !== "string" || !body.model || !edit) {
          throw new ModelApiError(400, "Expected a key ID, a model ID and either an allowed boolean or an alias string");
        }
        if (readModelApiSettings().environmentModels) throw new ModelApiError(409, "Model allowlist is set by the environment");
        if (edit.allowed && !(await getModels(request.signal)).some(({ id }) => id === body.model)) {
          throw new ModelApiError(404, "Model is not available in the global runtime");
        }
        await setModelApiModel(body.id, body.model, edit);
        return reply(readModelApiSettings());
      }
      if (request.method === "POST") {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name || name.length > 80) throw new ModelApiError(400, "API key name must be 1–80 characters");
        const created = await createModelApiKey(name);
        return reply(created, 201);
      }
      if (request.method === "DELETE") {
        if (typeof body.id !== "string" || !body.id) throw new ModelApiError(400, "API key ID is required");
        await deleteModelApiKey(body.id);
        return reply(readModelApiSettings());
      }
      return reply({ error: "Method not allowed" }, 405);
    } catch (error) {
      return error instanceof ModelApiError ? reply({ error: error.message }, error.status)
        : reply({ error: "Could not load or save model API settings" }, 500);
    }
  };
}
