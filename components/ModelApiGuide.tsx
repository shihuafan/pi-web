"use client";

import { useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { copyText } from "@/lib/clipboard";
import { exampleEndpoints, modelApiExample, type ExampleEndpoint } from "@/lib/model-api/examples";
import { ConfigButton, ConfigScopeSwitch, ConfigSectionTitle } from "./SettingsUi";

function CopyButton({ value, label }: { value: string; label: string }) {
  const { t } = useI18n();
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  return <>
    <ConfigButton size="small" aria-label={`${t("i18n.copy")} ${label}`} onClick={() => {
      void copyText(value).then(() => setState("copied"), () => setState("error"));
    }}>{t(state === "copied" ? "i18n.copied" : "i18n.copy")}</ConfigButton>
    {state === "error" && <span role="alert">{t("modelApi.manualCopy")}</span>}
  </>;
}

export function ModelApiGuide({ origin, models }: { origin: string; models: string[] }) {
  const { t } = useI18n();
  const [endpoint, setEndpoint] = useState<ExampleEndpoint>("chat");
  const [selection, setSelection] = useState("");
  const [language, setLanguage] = useState<"curl" | "python">("curl");
  const model = models.includes(selection) ? selection : models[0];
  const example = modelApiExample(origin, endpoint, model ?? "");
  const code = example[language];
  const method = endpoint === "models" ? "GET" : "POST";

  return (
    <section className="model-api-section model-api-guide">
      <div className="model-api-guide-options">
        <label><ConfigSectionTitle>{t("modelApi.guide")}</ConfigSectionTitle>
          <select className="model-api-input" value={endpoint} onChange={(event) => setEndpoint(event.target.value as ExampleEndpoint)}>
            {Object.entries(exampleEndpoints).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
          </select>
        </label>
        {endpoint !== "models" && model && <label><ConfigSectionTitle>{t("i18n.model")}</ConfigSectionTitle>
          <select className="model-api-input" dir="ltr" value={model} onChange={(event) => setSelection(event.target.value)}>
            {models.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>}
      </div>
      <div className="model-api-row">
        <span>Base URL · <code dir="ltr">{example.baseUrl}</code></span>
        <CopyButton key={example.baseUrl} value={example.baseUrl} label="Base URL" />
      </div>
      <div className="model-api-note" dir="ltr">
        <code>{method} {example.url}</code><br />
        <code>{example.auth}</code>
      </div>
      {endpoint !== "models" && !model ? <p>{t("modelApi.selectFirst")}</p> : <>
        <div className="model-api-example">
          <div className="model-api-row">
            <ConfigScopeSwitch size="small" label={t("config.examples")} value={language} onChange={setLanguage}
              options={[{ value: "curl", label: "cURL" }, { value: "python", label: "Python SDK" }]} />
            <CopyButton key={code} value={code} label={t("config.examples")} />
          </div>
          <pre dir="ltr"><code>{code}</code></pre>
        </div>
        <p className="model-api-note">{t("modelApi.keyHint")}</p>
      </>}
    </section>
  );
}
