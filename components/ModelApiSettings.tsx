"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/errors";
import { readJsonBody, readJsonOrThrow } from "@/lib/fetch-json";
import { environmentKeyId, type ModelApiCatalogItem, type ModelApiKeyCreated, type ModelApiSettings as Settings } from "@/lib/model-api/settings-types";
import { getLastSettingsSelection, setLastSettingsSelection } from "@/lib/settings-navigation";
import { ModelApiGuide } from "./ModelApiGuide";
import {
  ConfigButton, ConfigDetail, ConfigDetailHeader, ConfigDetailHeaderInfo, ConfigDetailStack, ConfigDetailTitle,
  ConfigEmptyState, ConfigListAction, ConfigPanelShell, ConfigSectionTitle, ConfigSidebar, ConfigSidebarGroupLabel,
  ConfigSidebarItem, ConfigSidebarList, ConfigSidebarText, ConfigSplitView, useConfigDetailNavigation,
} from "./SettingsUi";

const endpoint = "/api/model-api";

async function change<T>(method: "PUT" | "POST" | "DELETE", body: object) {
  return readJsonOrThrow<T>(await fetch(endpoint, {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  }));
}

function KeyModels({ modelIds, catalog, readOnly, busy, onChange }: {
  modelIds: string[];
  catalog: ModelApiCatalogItem[] | null;
  readOnly: boolean;
  busy: boolean;
  onChange: (model: string, allowed: boolean) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(!readOnly && !modelIds.length);
  const [filter, setFilter] = useState("");
  const selected = new Set(modelIds);
  const known = new Map(catalog?.map((model) => [model.id, model]));
  const query = filter.trim().toLowerCase();
  const available = modelIds.filter((id) => known.has(id));
  const visible = editing ? [
    ...modelIds.filter((id) => !known.has(id)).map((id) => ({ id, name: id })),
    ...known.values(),
  ].filter(({ id, name }) => !query || `${name} ${id}`.toLowerCase().includes(query)) : [];

  return <>
    <section className="model-api-section">
      <div className="model-api-row">
        <ConfigSectionTitle>{t("modelApi.models")} · {catalog ? available.length : modelIds.length}</ConfigSectionTitle>
        {!readOnly && <ConfigButton size="small" aria-expanded={editing} onClick={() => {
          setEditing(!editing);
          setFilter("");
        }}>{t(editing ? "models.done" : "modelApi.editModels")}</ConfigButton>}
      </div>
      {readOnly && <p className="model-api-note">{t("modelApi.environmentModels")}</p>}
      {catalog === null && <p role="status">{t("i18n.loading")}</p>}
      {editing ? <>
        <input className="model-api-input" type="search" aria-label={t("models.enabledFilter")} placeholder={t("chat.filterModels")}
          value={filter} onChange={(event) => setFilter(event.target.value)} />
        <div className="model-api-models">
          {visible.map(({ id, name }) => (
            <label className="model-api-model" key={id} title={name}>
              <input type="checkbox" checked={selected.has(id)} disabled={busy}
                onChange={(event) => onChange(id, event.target.checked)} />
              <code dir="ltr">{id}</code>
              {catalog && !known.has(id) && <span className="model-api-note">{t("modelApi.unavailable")}</span>}
            </label>
          ))}
          {catalog && !visible.length && <p className="model-api-note">{t(query ? "chat.noMatchingModels" : "chat.noAvailableModels")}</p>}
        </div>
      </> : <div className="model-api-chips">
        {modelIds.map((id) => <code key={id} dir="ltr">{id}{catalog && !known.has(id) && ` · ${t("modelApi.unavailable")}`}</code>)}
      </div>}
    </section>
    {catalog && <ModelApiGuide origin={window.location.origin} models={available} />}
  </>;
}

export function ModelApiSettings({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const { closeDetail } = useConfigDetailNavigation();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [catalog, setCatalog] = useState<ModelApiCatalogItem[] | null>(null);
  const [catalogError, setCatalogError] = useState(false);
  const [passwordRequired, setPasswordRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState(() => getLastSettingsSelection("model-api"));
  const [keyName, setKeyName] = useState("");
  const [newKey, setNewKey] = useState<ModelApiKeyCreated | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch(endpoint, { signal });
        if (response.status === 403) {
          const body = await readJsonBody<{ reason?: string; error?: string }>(response);
          if (body.reason === "password_required") { setPasswordRequired(true); return; }
          throw new Error(body.error ?? "HTTP 403");
        }
        setSettings(await readJsonOrThrow<Settings>(response));
      } catch (error) {
        if (!signal.aborted) setError(errorMessage(error));
        return;
      }
      try {
        const { models } = await readJsonOrThrow<{ models: ModelApiCatalogItem[] }>(await fetch(`${endpoint}?catalog=1`, { signal }));
        setCatalog(models);
      } catch {
        if (!signal.aborted) setCatalogError(true);
      }
    })();
    return () => controller.abort();
  }, []);

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await operation(); }
    catch (error) { setError(errorMessage(error)); }
    finally { setBusy(false); }
  }

  function select(id: string) {
    if (id) setLastSettingsSelection("model-api", id);
    setSelectedId(id);
    if (newKey?.info.id !== id) {
      setNewKey(null);
      setCopied(false);
    }
    setError("");
  }

  async function copyKey() {
    if (!newKey) return;
    try { await copyText(newKey.key); setCopied(true); }
    catch { setCopied(false); setError(t("modelApi.copyFailed")); }
  }

  if (!settings) return <ConfigEmptyState>
    {passwordRequired ? t("modelApi.passwordRequired") : error || t("i18n.loading")}
  </ConfigEmptyState>;

  const keys = [
    ...settings.keys,
    ...(settings.environmentKey ? [{ id: environmentKeyId, name: "PI_WEB_MODEL_API_KEY", prefix: "", modelIds: settings.modelIds }] : []),
  ];
  // An empty selection is the add pane. A deleted or missing selection falls back to the first key.
  const active = selectedId === "" ? undefined : keys.find(({ id }) => id === selectedId) ?? keys[0];

  return (
    <ConfigPanelShell embedded title={t("modelApi.title")} onClose={onClose}>
      <ConfigSplitView>
        <ConfigSidebar>
          <ConfigSidebarList>
            <ConfigSidebarGroupLabel aside={<span className="config-sidebar-group-count">{keys.length}</span>}>{t("modelApi.keys")}</ConfigSidebarGroupLabel>
            {keys.map(({ id, name, prefix, modelIds }) => (
              <ConfigSidebarItem key={id} className="model-api-key" active={id === active?.id} disabled={busy}
                title={name} onClick={() => select(id)}>
                <span className="model-api-key-info">
                  <ConfigSidebarText>{name}</ConfigSidebarText>
                  {prefix && <code dir="ltr">{prefix}…</code>}
                </span>
                <span className="config-sidebar-group-count" aria-label={`${t("modelApi.models")}: ${modelIds.length}`}>{modelIds.length}</span>
              </ConfigSidebarItem>
            ))}
            {!keys.length && <p className="config-sidebar-message is-empty">{t("modelApi.noKeys")}</p>}
          </ConfigSidebarList>
          <ConfigListAction active={!active} disabled={busy} onClick={() => select("")}>{t("modelApi.createKey")}</ConfigListAction>
        </ConfigSidebar>
        <ConfigDetail key={active?.id ?? "create"}>
          <ConfigDetailStack className="model-api-detail">
            {error && <p role="alert">{error}</p>}
            {!active ? <>
              <ConfigDetailTitle>{t("modelApi.createKey")}</ConfigDetailTitle>
              <form className="model-api-row" onSubmit={(event) => {
                event.preventDefault();
                if (busy || !keyName.trim()) return;
                void run(async () => {
                  const created = await change<ModelApiKeyCreated>("POST", { name: keyName });
                  setSettings({ ...settings, keys: [...settings.keys, created.info], enabled: settings.enabled || created.info.modelIds.length > 0 });
                  select(created.info.id);
                  setNewKey(created);
                  setKeyName("");
                });
              }}>
                <input className="model-api-input" value={keyName} onChange={(event) => setKeyName(event.target.value)}
                  aria-label={t("config.name")} placeholder={t("config.name")} required maxLength={80} />
                <ConfigButton type="submit" variant="primary" disabled={busy || !keyName.trim()}>{t("modelApi.createKey")}</ConfigButton>
              </form>
              <p className="model-api-note">{t(settings.environmentModels ? "modelApi.environmentModels" : "modelApi.newScope")}</p>
            </> : <>
              <ConfigDetailHeader>
                <ConfigDetailHeaderInfo>
                  <ConfigDetailTitle>{active.name}</ConfigDetailTitle>
                  {active.prefix && <code dir="ltr" className="model-api-note">{active.prefix}…</code>}
                </ConfigDetailHeaderInfo>
                {active.id !== environmentKeyId && <ConfigButton variant="danger" size="small" disabled={busy}
                  aria-label={`${t("i18n.delete")} ${active.name}`}
                  onClick={() => {
                    if (window.confirm(t("modelApi.deleteConfirm", { name: active.name }))) {
                      void run(async () => {
                        const updated = await change<Settings>("DELETE", { id: active.id });
                        setSettings(updated);
                        select(updated.keys[0]?.id ?? (updated.environmentKey ? environmentKeyId : ""));
                        closeDetail();
                      });
                    }
                  }}>{t("i18n.delete")}</ConfigButton>}
              </ConfigDetailHeader>
              {active.id === environmentKeyId && <p className="model-api-note">{t("modelApi.environmentKey")}</p>}
              {newKey?.info.id === active.id && <div className="model-api-section model-api-secret">
                <p>{t("modelApi.copyOnce")}</p>
                <div className="model-api-row">
                  <input className="model-api-input" dir="ltr" readOnly value={newKey.key} aria-label={t("modelApi.keys")} spellCheck={false}
                    autoComplete="off" onFocus={(event) => event.target.select()} />
                  <ConfigButton size="small" onClick={() => void copyKey()}>{t(copied ? "i18n.copied" : "i18n.copy")}</ConfigButton>
                  <ConfigButton size="small" onClick={() => { setNewKey(null); setCopied(false); }}>{t("i18n.close")}</ConfigButton>
                </div>
              </div>}
              {catalogError && <p role="alert">{t("modelApi.catalogError")}</p>}
              <KeyModels modelIds={active.modelIds} catalog={catalog} readOnly={settings.environmentModels} busy={busy}
                onChange={(model, allowed) => void run(async () => {
                  setSettings(await change<Settings>("PUT", { id: active.id, model, allowed }));
                })} />
            </>}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
    </ConfigPanelShell>
  );
}
