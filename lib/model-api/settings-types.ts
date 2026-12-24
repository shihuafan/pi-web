export const environmentKeyId = "environment";

export interface ModelApiAccess {
  /** Only actual provider/model IDs grant access. Omitted aliases use that ID as-is. */
  modelIds: string[];
  aliases: Record<string, string>;
}

export function publicModelId({ aliases }: ModelApiAccess, id: string) {
  return Object.hasOwn(aliases, id) ? aliases[id] : id;
}

export type ModelApiEdit = { allowed: boolean } | { alias: string };

export interface ModelApiKeyInfo extends ModelApiAccess {
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
}

/** Top-level access belongs to the environment key, or the server-wide override. */
export interface ModelApiSettings extends ModelApiAccess {
  enabled: boolean;
  environmentModels: boolean;
  environmentKey: boolean;
  keys: ModelApiKeyInfo[];
}

export interface ModelApiCatalogItem {
  id: string;
  name: string;
}

export interface ModelApiKeyCreated {
  key: string;
  info: ModelApiKeyInfo;
}
