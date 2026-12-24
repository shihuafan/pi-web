import { modelApi } from "@/lib/model-api";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return modelApi.generate("responses", request);
}
