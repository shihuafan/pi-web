import { getAgentDir, SettingsManager } from "@earendil-works/pi-coding-agent";
import { deferredProviderModels, withDeferredProviderModels } from "./deferred-provider-models";
import {
  computeEnabledModelsState,
  constrainProviderEntries,
  exactPatternSuffix,
  renameModelPatterns,
  renameProviderPatterns,
  setModelsEnabled,
  type ProviderRename,
} from "./enabled-models";
import {
  buildEnabledModelsInput,
  modelRef,
  resolvePatternMatches,
  resolveProviderGlobs,
  withEnabledModelsWrite,
  writeEnabledModels,
} from "./enabled-models-runtime";
import { isRecord } from "./is-record";
import { getModelRuntimeWithExtensions } from "./model-runtime";
import { invalidateModelsCache } from "./models-cache";
import { readModelsConfig, writeModelsConfig } from "./models-config-store";
import { errorMessage } from "./errors";

interface ModelRenames {
  renames: readonly ProviderRename[];
  /** The target here is already a fully qualified ref under the new provider id. */
  modelRenames: readonly ProviderRename[];
}

function configuredRefs(config: Record<string, unknown>): Set<string> {
  const refs = new Set<string>();
  if (isRecord(config.providers)) {
    for (const [provider, entry] of Object.entries(config.providers)) {
      if (!isRecord(entry) || !Array.isArray(entry.models)) continue;
      for (const model of entry.models) {
        if (isRecord(model) && typeof model.id === "string" && model.id.trim()) {
          refs.add(modelRef({ provider, id: model.id }));
        }
      }
    }
  }
  return refs;
}

async function catalogSnapshot() {
  const runtime = await getModelRuntimeWithExtensions();
  return {
    // Unlike availability, this still contains models whose providers are signed out.
    known: [...runtime.getModels(), ...deferredProviderModels(runtime)],
    available: await withDeferredProviderModels(runtime).getAvailable(),
  };
}

export async function saveModelsConfig(config: Record<string, unknown>, { renames, modelRenames }: ModelRenames): Promise<void> {
  const agentDir = getAgentDir();
  await withEnabledModelsWrite(agentDir, async () => {
    // models.json is global. Repair the global scope even when the active project
    // overrides it, but never edit a project's hand-written settings file.
    const settings = SettingsManager.create(agentDir, agentDir, { projectTrusted: false });
    const original = settings.getEnabledModels();
    if (!original?.length) {
      writeModelsConfig(config);
      return;
    }

    const oldRefs = configuredRefs(readModelsConfig());
    const before = await catalogSnapshot();
    const scopeBefore = computeEnabledModelsState(await buildEnabledModelsInput(original, before.available));
    writeModelsConfig(config);

    try {
      const after = await catalogSnapshot();
      const retained = new Set([...configuredRefs(config), ...after.known.map(modelRef)].map((ref) => ref.toLowerCase()));
      const deleted = new Set([...oldRefs].filter((ref) => !retained.has(ref.toLowerCase())));
      const movedModels = renameModelPatterns(original, modelRenames) ?? original;
      const movedProviders = renameProviderPatterns(original, renames) ?? original;
      const rewritten = original.map((pattern, i) => movedModels[i] === pattern ? movedProviders[i] : movedModels[i]);

      let patterns: string[] | undefined = rewritten;
      if (deleted.size) {
        const oldMatches = await resolvePatternMatches(original, before.known);
        const newMatches = await resolvePatternMatches(rewritten, after.known);
        patterns = rewritten.filter((pattern, i) => {
          if (movedModels[i] !== original[i]) return true;
          const matches = oldMatches[i].matched;
          if (!matches.length || !matches.every((ref) => deleted.has(ref))) return true;
          if (!newMatches[i].matched.length) return false;
          // An exact provider/id should not silently retarget to a fuzzy match
          // after deleting it. Wildcards and other patterns keep any survivors.
          return pattern !== original[i] || !matches.some((ref) => exactPatternSuffix(pattern, ref) !== undefined);
        });
        if (patterns.length === 0) patterns = undefined;
      }

      // Re-check provider globs against the new catalog and keep complete providers on.
      let input = await buildEnabledModelsInput(patterns, after.available);
      const constrained = constrainProviderEntries(input);
      if (constrained.ok && constrained.changed) {
        patterns = constrained.patterns;
        input = await buildEnabledModelsInput(patterns, after.available);
      }
      if (!scopeBefore.allEnabled) {
        const enabledBefore = new Set(scopeBefore.enabled);
        const fullyEnabled = new Set(before.available.map((model) => model.provider));
        for (const model of before.available) {
          if (!enabledBefore.has(modelRef(model))) fullyEnabled.delete(model.provider);
        }
        const restoredProviders = new Set([...fullyEnabled].map((id) => renames.find(({ from }) => from === id)?.to ?? id));
        const current = new Set(input.resolutions.flatMap(({ matched }) => matched));
        const missing = after.available.filter((model) => restoredProviders.has(model.provider) && !current.has(modelRef(model))).map(modelRef);
        if (missing.length) {
          if (current.size === 0) {
            // A glob can lose every match (e.g. all ids now contain slashes).
            // Do not materialize "all models" from that temporary empty scope.
            patterns = [...(patterns ?? []), ...missing];
          } else {
            const edit = setModelsEnabled({ ...input, providerGlobs: await resolveProviderGlobs(after.available) }, missing, true);
            if (edit.ok) patterns = edit.patterns;
          }
        }
      }

      if (!patterns || patterns.length !== original.length || patterns.some((pattern, i) => pattern !== original[i])) {
        await writeEnabledModels(settings, patterns);
      }
    } catch (error) {
      throw new Error(`models.json was saved, but enabledModels could not be updated: ${errorMessage(error)}`, { cause: error });
    } finally {
      // A concurrent selector load may have seen the old scope during this save.
      invalidateModelsCache();
    }
  });
}
