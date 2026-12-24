export const environmentKeyId = "environment";

export interface ModelApiKeyInfo {
  modelIds: string[];
  id: string;
  name: string;
  prefix: string;
  createdAt: number;
}

export interface ModelApiSettings {
  enabled: boolean;
  environmentModels: boolean;
  environmentKey: boolean;
  /** The environment key's allowlist, or the server-wide override when configured. */
  modelIds: string[];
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
