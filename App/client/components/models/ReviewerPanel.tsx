import React from "react";
import { ShieldCheck } from "lucide-react";
import { api, type AIModel } from "../../lib/api";
import { companyModelPath } from "../../lib/companyModels";
import { errorMessage } from "../../lib/errors";
import { describeModel } from "../../lib/modelSummary";
import { Card, CardBody } from "../ui/Card";
import { FormError } from "../ui/FormError";
import { Select } from "../ui/Select";

/** `GET/PUT /api/companies/:cid/models/reviewer` (`services/reviewerModel.ts`). */
export type ReviewerSettings = {
  chosenModelId: string | null;
  automaticModelId: string | null;
  effectiveModelId: string | null;
  source: "chosen" | "automatic" | null;
};

const AUTOMATIC = "automatic";

/**
 * The Reviewer: which AI Model checks what AI Employees tell people. One short,
 * focused check per question or post is where the strongest brain pays off,
 * even for an employee that does its legwork on a small model — so by default
 * Genosyn picks the most capable model connected, and an owner or admin can
 * name one instead. Saving is the change itself; the line under the picker says
 * which model checks now.
 */
export function ReviewerPanel({ companyId, models }: { companyId: string; models: AIModel[] }) {
  const [settings, setSettings] = React.useState<ReviewerSettings | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const path = `${companyModelPath(companyId)}/reviewer`;
  // Which models exist and whether each is connected decide the automatic pick;
  // a reload that changes neither needs no new answer.
  const modelsKey = models.map((model) => `${model.id}:${model.status}`).join(",");

  React.useEffect(() => {
    let live = true;
    api
      .get<ReviewerSettings>(path)
      .then((next) => {
        if (live) setSettings(next);
      })
      .catch((err) => {
        if (live) setError(errorMessage(err));
      });
    return () => {
      live = false;
    };
    // A model added, removed or reconnected can change the automatic pick.
  }, [path, modelsKey]);

  const label = (id: string | null) => {
    const model = models.find((entry) => entry.id === id);
    return model ? describeModel(model) : null;
  };

  async function choose(value: string) {
    setSaving(true);
    setError(null);
    try {
      setSettings(
        await api.put<ReviewerSettings>(path, { modelId: value === AUTOMATIC ? null : value }),
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const automaticLabel = label(settings?.automaticModelId ?? null);
  const effectiveLabel = label(settings?.effectiveModelId ?? null);
  const fellBack =
    settings?.chosenModelId && settings.effectiveModelId !== settings.chosenModelId;

  return (
    <Card>
      <CardBody className="flex flex-col gap-3">
        <div className="flex items-start gap-3">
          <ShieldCheck
            size={18}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-indigo-500 dark:text-indigo-400"
          />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Reviewer</h2>
            <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
              Checks what AI Employees tell people before it reaches you — new questions for the
              Decision stack and channel posts — and grades their Runs. It reads only what the
              employee wrote and the evidence Genosyn gathered for it, so even an employee on a
              small model gets a strong second opinion.
            </p>
          </div>
        </div>
        <div className="max-w-md">
          <label
            htmlFor="reviewer-model"
            className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300"
          >
            Reviewer model
          </label>
          <Select
            id="reviewer-model"
            value={settings ? (settings.chosenModelId ?? AUTOMATIC) : AUTOMATIC}
            disabled={!settings || saving}
            onChange={(event) => void choose(event.target.value)}
          >
            <option value={AUTOMATIC}>
              {automaticLabel ? `Automatic (${automaticLabel})` : "Automatic"}
            </option>
            {models.map((model) => (
              <option key={model.id} value={model.id}>
                {describeModel(model)}
              </option>
            ))}
          </Select>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400" data-reviewer-now>
            {!settings
              ? "Loading…"
              : effectiveLabel
                ? fellBack
                  ? `Your pick can't answer right now, so ${effectiveLabel} is checking.`
                  : `${effectiveLabel} is checking now.`
                : "No connected model can check right now; each employee's own model checks instead."}
          </p>
        </div>
        {error && <FormError message={error} />}
      </CardBody>
    </Card>
  );
}
