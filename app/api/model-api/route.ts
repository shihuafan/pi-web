import type { NextRequest } from "next/server";
import { createModelApiAdmin } from "@/lib/model-api/admin";
import { getModelRuntimeWithExtensions } from "@/lib/model-runtime";
import { PI_WEB_SESSION_COOKIE } from "@/lib/web-auth";

export const dynamic = "force-dynamic";

const admin = createModelApiAdmin(async (signal) => {
  const runtime = await getModelRuntimeWithExtensions();
  signal.throwIfAborted();
  return (await runtime.getAvailable(undefined, { signal })).map((model) => ({
    id: `${model.provider}/${model.id}`, name: model.name,
  }));
});

function handle(request: NextRequest) {
  return admin(request, request.cookies.get(PI_WEB_SESSION_COOKIE)?.value);
}

export { handle as GET, handle as PUT, handle as POST, handle as DELETE };
