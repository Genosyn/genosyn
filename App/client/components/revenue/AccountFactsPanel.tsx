import React from "react";
import { BookMarked, History, Plus, Trash2 } from "lucide-react";
import { api, type AccountFact } from "../../lib/api";
import { errorMessage } from "../../lib/errors";
import { Button } from "../ui/Button";
import { FormError } from "../ui/FormError";
import { Input } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { ButtonSpinner } from "../ui/Spinner";
import { Textarea } from "../ui/Textarea";

/**
 * An account's facts (`services/accountFacts.ts`): what the company knows
 * about it, dated and sourced, written by teammates and AI Employees. Every AI
 * Employee with Revenue access reads them where it works, so a fact added here
 * reaches the next one that reads a thread with these people or asks about
 * them. A newer fact on a subject replaces the older one, which History keeps.
 */

function today(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

export function AccountFactsPanel({
  companyId,
  accountId,
}: {
  companyId: string;
  accountId: string;
}) {
  const base = `/api/companies/${companyId}/revenue/accounts/${accountId}/facts`;
  const [facts, setFacts] = React.useState<AccountFact[] | null>(null);
  const [history, setHistory] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [removingId, setRemovingId] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const reload = React.useCallback(async () => {
    const result = await api.get<{ facts: AccountFact[] }>(`${base}${history ? "?history=1" : ""}`);
    setFacts(result.facts);
    setError(null);
  }, [base, history]);

  React.useEffect(() => {
    reload().catch((cause) => {
      setFacts([]);
      setError(errorMessage(cause));
    });
  }, [reload]);

  async function remove(fact: AccountFact) {
    setRemovingId(fact.id);
    try {
      await api.del(`${base}/${fact.id}`);
      // Removing a current fact can bring back the one it replaced.
      await reload();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setRemovingId(null);
    }
  }

  const current = facts?.filter((fact) => !fact.supersededAt) ?? [];
  const replaced = facts?.filter((fact) => fact.supersededAt) ?? [];

  return (
    <section
      data-account-facts
      className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900"
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100">
            <BookMarked size={16} aria-hidden="true" /> Account facts
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            What the company knows about this account, dated and sourced. AI Employees with Revenue
            access read these before they ask anyone about it.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setHistory((value) => !value)}
            aria-pressed={history}
          >
            <History size={14} aria-hidden="true" /> {history ? "Hide history" : "History"}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
            <Plus size={14} aria-hidden="true" /> Add
          </Button>
        </div>
      </div>
      {error && <FormError message={error} />}
      {facts === null ? null : current.length === 0 && replaced.length === 0 ? (
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Nothing recorded yet. Facts arrive as AI Employees learn them and as teammates answer
          Decisions about this account.
        </p>
      ) : (
        <ul className="space-y-2">
          {[...current, ...replaced].map((fact) => (
            <li
              key={fact.id}
              data-account-fact
              className={`flex min-w-0 items-start gap-3 rounded-lg border border-slate-100 p-3 dark:border-slate-800 ${
                fact.supersededAt ? "opacity-60" : ""
              }`}
            >
              <div className="min-w-0 flex-1">
                <p className="break-words text-sm text-slate-800 dark:text-slate-200">
                  <span className="font-medium text-slate-900 dark:text-slate-100">
                    {fact.subject}
                  </span>{" "}
                  — {fact.fact}
                </p>
                <p className="mt-0.5 break-words text-xs text-slate-500 dark:text-slate-400">
                  As of {fact.asOf.slice(0, 10)}
                  {fact.source.label ? ` · ${fact.source.label}` : ""}
                  {fact.recordedBy ? ` · ${fact.recordedBy.name}` : ""}
                  {fact.supersededAt ? ` · replaced ${fact.supersededAt.slice(0, 10)}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void remove(fact)}
                disabled={removingId === fact.id}
                aria-busy={removingId === fact.id || undefined}
                className="touch-target relative shrink-0 rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 focus-visible:outline-focus dark:hover:bg-rose-950"
                aria-label={`Remove the fact on ${fact.subject}`}
              >
                {removingId === fact.id ? <ButtonSpinner size={14} /> : <Trash2 size={14} />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <AddFactModal
        open={adding}
        base={base}
        onClose={() => setAdding(false)}
        onAdded={() => {
          setAdding(false);
          void reload();
        }}
      />
    </section>
  );
}

function AddFactModal({
  open,
  base,
  onClose,
  onAdded,
}: {
  open: boolean;
  base: string;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [subject, setSubject] = React.useState("");
  const [fact, setFact] = React.useState("");
  const [asOf, setAsOf] = React.useState(today());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    setSubject("");
    setFact("");
    setAsOf(today());
    setError(null);
  }, [open]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post(base, { subject, fact, asOf });
      onAdded();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="Add an account fact">
      <form onSubmit={submit} className="space-y-4">
        <Input
          label="Subject"
          value={subject}
          maxLength={120}
          placeholder="Master services agreement"
          onChange={(event) => setSubject(event.target.value)}
          required
        />
        <Textarea
          label="Fact"
          rows={3}
          value={fact}
          maxLength={600}
          placeholder="Fully signed by both sides."
          onChange={(event) => setFact(event.target.value)}
          required
        />
        <Input
          label="As of"
          type="date"
          value={asOf}
          max={today()}
          onChange={(event) => setAsOf(event.target.value)}
          required
        />
        <p className="text-xs text-slate-500 dark:text-slate-400">
          A fact on a subject the account already has replaces the current one; History keeps the
          older one.
        </p>
        {error && <FormError message={error} />}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || !subject.trim() || !fact.trim()}>
            {busy ? <ButtonSpinner size={14} /> : null} Add fact
          </Button>
        </div>
      </form>
    </Modal>
  );
}
