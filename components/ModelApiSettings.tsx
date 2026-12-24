"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { errorMessage } from "@/lib/errors";
import { readJsonBody, readJsonOrThrow } from "@/lib/fetch-json";
import {
  environmentKeyId, publicModelId, type ModelApiAccess, type ModelApiCatalogItem,
  type ModelApiEdit, type ModelApiKeyCreated, type ModelApiSettings as Settings,
} from "@/lib/model-api/settings-types";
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

function ModelAliasEditor({ id, access, busy, onSave, onCancel }: {
  id: string;
  access: ModelApiAccess;
  busy: boolean;
  onSave: (alias: string) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const current = publicModelId(access, id);
  const [value, setValue] = useState(current === id ? "" : current);
  const next = value.trim() || id;
  const duplicate = access.modelIds.some((other) => other !== id && publicModelId(access, other) === next);
  return <form className="model-api-row" onSubmit={(event) => {
    event.preventDefault();
    if (!busy && !duplicate) onSave(value);
  }} onKeyDown={(event) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.stopPropagation();
      if (!busy) onCancel();
    }
  }}>
    <input autoFocus className="model-api-input" dir="ltr" value={value} placeholder={id}
      aria-label={`${t("modelApi.publicModel")} · ${id}`} aria-invalid={duplicate} disabled={busy}
      spellCheck={false} maxLength={256} onChange={(event) => setValue(event.target.value)} />
    {duplicate && <span role="alert">{t("modelApi.duplicateName")}</span>}
    <ConfigButton type="submit" size="small" variant="primary" disabled={busy || duplicate}>{t("i18n.save")}</ConfigButton>
    <ConfigButton size="small" disabled={busy} onClick={onCancel}>{t("i18n.cancel")}</ConfigButton>
  </form>;
}

function KeyModels({ access, catalog, readOnly, busy, onChange }: {
  access: ModelApiAccess;
  catalog: ModelApiCatalogItem[] | null;
  readOnly: boolean;
  busy: boolean;
  onChange: (model: string, edit: ModelApiEdit) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const { modelIds } = access;
  const [editing, setEditing] = useState(!readOnly && !modelIds.length);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const selected = new Set(modelIds);
  const known = new Map(catalog?.map((model) => [model.id, model]));
  const query = filter.trim().toLowerCase();
  const available = modelIds.filter((id) => known.has(id)).map((id) => ({ id, publicId: publicModelId(access, id) }));
  const visible = editing ? [
    ...modelIds.filter((id) => !known.has(id)), ...known.keys(),
  ].filter((id) => !query || `${known.get(id)?.name ?? ""} ${id} ${publicModelId(access, id)}`.toLowerCase().includes(query)) : modelIds;

  return <>
    <section className="model-api-section">
      <div className="model-api-row">
        <ConfigSectionTitle>{t("modelApi.models")} · {catalog ? available.length : modelIds.length}</ConfigSectionTitle>
        {!readOnly && <ConfigButton size="small" disabled={busy || !!renaming} aria-expanded={editing} onClick={() => {
          setEditing(!editing);
          setFilter("");
        }}>{t(editing ? "models.done" : "modelApi.editModels")}</ConfigButton>}
      </div>
      {readOnly && <p className="model-api-note">{t("modelApi.environmentModels")}</p>}
      {catalog === null && <p role="status">{t("i18n.loading")}</p>}
      {editing && <input className="model-api-input" type="search" aria-label={t("models.enabledFilter")} placeholder={t("chat.filterModels")}
        disabled={!!renaming} value={filter} onChange={(event) => setFilter(event.target.value)} />}
      {visible.length > 0 ? <div className="model-api-models">
        <table aria-label={t("modelApi.models")}>
          <thead><tr><th scope="col">{t("modelApi.actualModel")}</th><th scope="col">{t("modelApi.publicModel")}</th></tr></thead>
          <tbody>{visible.map((id) => {
            const publicId = publicModelId(access, id);
            const model = <code dir="ltr" title={known.get(id)?.name}>{id}</code>;
            return <tr key={id}>
              <td>
                {editing ? <label>
                  <input type="checkbox" checked={selected.has(id)} disabled={busy || !!renaming}
                    onChange={(event) => void onChange(id, { allowed: event.target.checked })} />
                  {model}
                </label> : model}
                {catalog && !known.has(id) && <span className="model-api-note"> · {t("modelApi.unavailable")}</span>}
              </td>
              <td>{renaming === id ? (
                <ModelAliasEditor id={id} access={access} busy={busy} onCancel={() => setRenaming(null)}
                  onSave={async (alias) => { if (await onChange(id, { alias })) setRenaming(null); }} />
              ) : selected.has(id) ? (
                <div className="model-api-row">
                  <code dir="ltr">{publicId}</code>
                  {!readOnly && <ConfigButton size="small" disabled={busy || !!renaming} aria-label={`${t("i18n.rename")} ${id}`}
                    onClick={() => setRenaming(id)}>{t("i18n.rename")}</ConfigButton>}
                </div>
              ) : "—"}</td>
            </tr>;
          })}</tbody>
        </table>
      </div> : catalog && <p className="model-api-note">{t(query ? "chat.noMatchingModels" : "chat.noAvailableModels")}</p>}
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
    try { await operation(); return true; }
    catch (error) { setError(errorMessage(error)); return false; }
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
    ...(settings.environmentKey ? [{ id: environmentKeyId, name: "PI_WEB_MODEL_API_KEY", prefix: "", modelIds: settings.modelIds, aliases: settings.aliases }] : []),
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
              <KeyModels access={active} catalog={catalog} readOnly={settings.environmentModels} busy={busy}
                onChange={(model, edit) => run(async () => {
                  setSettings(await change<Settings>("PUT", { id: active.id, model, ...edit }));
                })} />
            </>}
          </ConfigDetailStack>
        </ConfigDetail>
      </ConfigSplitView>
    </ConfigPanelShell>
  );
}
