import { modelApi } from "@/lib/model-api";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return modelApi.list(request);
}
