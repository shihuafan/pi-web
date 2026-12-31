import { NextResponse } from "next/server";
import { ModelsConfigReadError, readModelsConfig } from "@/lib/models-config-store";
import { saveModelsConfig } from "@/lib/models-config-save";
import type { ProviderRename } from "@/lib/enabled-models";
import { isRecord } from "@/lib/is-record";
import { ContextWindowError, normalizeContextWindowOverrides } from "@/lib/model-context";
import { checkProviderEntries, ProviderEntryError } from "@/lib/model-provider-check";
import { checkImageMaxBytes, ImageMaxBytesError } from "@/lib/model-image-limits";
import { checkSamplingParams, SamplingParamsError } from "@/lib/model-sampling-params";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(readModelsConfig());
  } catch (error) {
    if (error instanceof ModelsConfigReadError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}

function renamePairs(value: unknown): ProviderRename[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const result: ProviderRename[] = [];
  for (const pair of value) {
    if (!isRecord(pair) || typeof pair.from !== "string" || typeof pair.to !== "string" || !pair.from || !pair.to) return null;
    if (pair.from !== pair.to) result.push({ from: pair.from, to: pair.to });
  }
  return result;
}

export async function PUT(req: Request) {
  try {
    const body: unknown = await req.json();
    if (!isRecord(body)) return NextResponse.json({ error: "Invalid models config" }, { status: 400 });
    // The original route accepted the raw models.json object. The panel sends
    // a draft and its rename intents together so the server can repair scope on Save.
    const wrapped = Object.hasOwn(body, "config");
    const draft = wrapped ? body.config : body;
    const renames = renamePairs(wrapped ? body.renames : undefined);
    const modelRenames = renamePairs(wrapped ? body.modelRenames : undefined);
    if (!isRecord(draft) || !renames || !modelRenames) {
      return NextResponse.json({ error: "Invalid models config save" }, { status: 400 });
    }
    const config = normalizeContextWindowOverrides(draft);
    checkProviderEntries(config);
    checkImageMaxBytes(config);
    checkSamplingParams(config);
    await saveModelsConfig(config, { renames, modelRenames });
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof ContextWindowError || error instanceof ProviderEntryError || error instanceof ImageMaxBytesError || error instanceof SamplingParamsError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof ModelsConfigReadError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    return NextResponse.json({ error: String(error) }, { status: 500 });
  }
}
