import React from "react";
import { useOutletContext } from "react-router-dom";
import { useAskAiPageContext } from "../components/askAi/AskAiProvider";
import {
  Archive,
  ArchiveRestore,
  Eye,
  Mail,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { api, Vendor } from "../lib/api";
import { fieldsMatchWords } from "../lib/listSearch";
import { canWriteFinance } from "../lib/subpages";
import { Breadcrumbs } from "../components/AppShell";
import { useLiveRefetch } from "../components/CompanySocket";
import { Button } from "../components/ui/Button";
import { Spinner } from "../components/ui/Spinner";
import { Modal } from "../components/ui/Modal";
import { Input } from "../components/ui/Input";
import { ListSearchBar, NoListMatches, useListSearch } from "../components/ui/ListSearch";
import { Textarea } from "../components/ui/Textarea";
import { FormError } from "../components/ui/FormError";
import { useBackgroundAction, useDialog } from "../components/ui/Dialog";
import { Menu, MenuItem, MenuSeparator } from "../components/ui/Menu";
import { errorMessage } from "../lib/errors";
import { FinanceReadOnlyNote } from "@/components/finance/FinanceReadOnly";
import { FinanceOutletCtx } from "./FinanceLayout";

const NOUN = { one: "vendor", many: "vendors" };

/**
 * Vendors page. Phase G of the Finance milestone (M19). Mirrors the
 * Customers page; same modal-edit, archive-or-delete affordances. Two
 * pages stay separate (rather than one shared "Counterparties" view)
 * because billing-side and supplier-side workflows diverge fast as
 * Phase G+ adds vendor-specific fields (W-9 status, payment terms).
 *
 * A read-only Member can't add, edit, archive, or delete a vendor, but the
 * editor is the only place a vendor's phone, address, and notes show, so
 * they get it as a read-only view instead of losing those details.
 *
 * The search box (`ListSearch`) finds vendors by name, email or tax number
 * among those listed — archived ones too while Show archived is ticked — and
 * the address keeps it as `?q=`.
 */
export default function FinanceVendors() {
  const { company } = useOutletContext<FinanceOutletCtx>();
  const canWrite = canWriteFinance(company);
  const background = useBackgroundAction();
  const dialog = useDialog();
  const search = useListSearch();
  const [vendors, setVendors] = React.useState<Vendor[] | null>(null);
  const [showArchived, setShowArchived] = React.useState(false);
  const [editing, setEditing] = React.useState<Vendor | "new" | null>(null);
  // The vendor being edited is what Ask AI means by "this vendor".
  useAskAiPageContext(
    editing && editing !== "new" ? [{ kind: "vendor", id: editing.id }] : null,
  );

  const reload = React.useCallback(async () => {
    const list = await api.get<Vendor[]>(
      `/api/companies/${company.id}/vendors?archived=${showArchived}`,
    );
    setVendors(list);
  }, [company.id, showArchived]);

  React.useEffect(() => {
    reload().catch(() => setVendors([]));
  }, [reload]);

  useLiveRefetch("vendor", reload);

  const visible = React.useMemo(
    () =>
      vendors?.filter((v) => fieldsMatchWords([v.name, v.email, v.taxNumber], search.words)) ??
      null,
    [vendors, search.words],
  );

  function archive(v: Vendor) {
    const archived = !v.archivedAt;
    const originalIndex = vendors?.findIndex((item) => item.id === v.id) ?? -1;
    const optimistic = { ...v, archivedAt: archived ? new Date().toISOString() : null };
    setVendors((current) => {
      if (!current) return current;
      if (archived && !showArchived) return current.filter((item) => item.id !== v.id);
      return current.map((item) => (item.id === v.id ? optimistic : item));
    });
    background(
      () =>
        api.patch<Vendor>(`/api/companies/${company.id}/vendors/${v.slug}`, {
          archived,
        }),
      {
        title: "Couldn’t update the vendor",
        error: (error) => `${errorMessage(error)} The change was undone.`,
        onSuccess: () => void reload(),
        onError: () => {
          setVendors((current) => {
            if (!current) return current;
            if (current.some((item) => item.id === v.id)) {
              return current.map((item) => (item.id === v.id ? v : item));
            }
            const next = [...current];
            next.splice(Math.max(0, Math.min(originalIndex, next.length)), 0, v);
            return next;
          });
        },
      },
    );
  }

  async function remove(v: Vendor) {
    const ok = await dialog.confirm({
      title: `Delete ${v.name}?`,
      message: "Vendors with bills cannot be deleted.",
      variant: "danger",
      confirmLabel: "Delete",
    });
    if (!ok) return;
    const originalIndex = vendors?.findIndex((item) => item.id === v.id) ?? -1;
    setVendors((current) => current?.filter((item) => item.id !== v.id) ?? current);
    background(() => api.del(`/api/companies/${company.id}/vendors/${v.slug}`), {
      title: "Couldn’t delete the vendor",
      error: (error) => `${errorMessage(error)} It has been restored.`,
      onError: () => {
        setVendors((current) => {
          if (!current || current.some((item) => item.id === v.id)) return current;
          const next = [...current];
          next.splice(Math.max(0, Math.min(originalIndex, next.length)), 0, v);
          return next;
        });
      },
    });
  }

  return (
    <div className="page-shell p-4 sm:p-8">
      <div className="mb-6">
        <Breadcrumbs
          items={[{ label: "Finance", to: `/c/${company.slug}/finance` }, { label: "Vendors" }]}
        />
      </div>
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-100">Vendors</h1>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              className="rounded border-slate-300"
            />
            Show archived
          </label>
          {canWrite && (
            <Button onClick={() => setEditing("new")}>
              <Plus size={14} /> New vendor
            </Button>
          )}
        </div>
      </div>

      {vendors && (vendors.length > 0 || search.words.length > 0) && (
        <ListSearchBar
          search={search}
          noun={NOUN}
          placeholder="Search by name, email or tax number"
          matches={visible?.length ?? 0}
        />
      )}

      {vendors === null || visible === null ? (
        <div className="flex justify-center p-16">
          <Spinner size={20} />
        </div>
      ) : vendors.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-white p-12 text-center dark:border-slate-700 dark:bg-slate-900">
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No vendors yet
          </h3>
          {canWrite && (
            <>
              <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                Add the suppliers and contractors you pay so you can record bills.
              </p>
              <div className="mt-4">
                <Button onClick={() => setEditing("new")}>
                  <Plus size={14} /> New vendor
                </Button>
              </div>
            </>
          )}
        </div>
      ) : visible.length === 0 ? (
        <NoListMatches
          search={search}
          noun={NOUN}
          hint={
            showArchived
              ? "Search finds vendors by name, email or tax number."
              : "Search finds vendors by name, email or tax number. Archived vendors are left out until you tick Show archived."
          }
        />
      ) : (
        // Scrolls sideways on a phone rather than cutting a long email off.
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-900">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50/80 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Name</th>
                <th className="px-4 py-2 text-left font-medium">Email</th>
                <th className="px-4 py-2 text-left font-medium">Currency</th>
                <th className="px-4 py-2 text-right font-medium">&nbsp;</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {visible.map((v) => (
                <tr key={v.id} className={v.archivedAt ? "opacity-60" : ""}>
                  <td className="px-4 py-3">
                    {/* Opens the vendor: to edit, or read-only for a Member who
                      cannot change finances — what the row's own button does. */}
                    <button
                      type="button"
                      onClick={() => setEditing(v)}
                      className="text-left font-medium text-slate-900 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-indigo-500 dark:text-slate-100"
                    >
                      {v.name}
                    </button>
                    {v.taxNumber && (
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        Tax #: {v.taxNumber}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {v.email ? (
                      <span className="inline-flex items-center gap-1">
                        <Mail size={12} /> {v.email}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {v.currency}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {canWrite ? (
                      <RowMenu
                        vendor={v}
                        onEdit={() => setEditing(v)}
                        onArchive={() => archive(v)}
                        onDelete={() => remove(v)}
                      />
                    ) : (
                      <button
                        onClick={() => setEditing(v)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                        aria-label={`View ${v.name}`}
                        title="View details"
                      >
                        <Eye size={16} />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <VendorEditor
          companyId={company.id}
          vendor={editing === "new" ? null : editing}
          readOnly={!canWrite}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function RowMenu({
  vendor,
  onEdit,
  onArchive,
  onDelete,
}: {
  vendor: Vendor;
  onEdit: () => void;
  onArchive: () => void;
  onDelete: () => void;
}) {
  const archived = !!vendor.archivedAt;
  return (
    <Menu
      align="right"
      width={176}
      trigger={({ ref, onClick }) => (
        <button
          ref={ref}
          onClick={onClick}
          className="touch-target relative rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          aria-label="Row menu"
        >
          <MoreHorizontal size={16} />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuItem
            icon={<Pencil size={14} />}
            label="Edit"
            onSelect={() => {
              close();
              onEdit();
            }}
          />
          <MenuItem
            icon={archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            label={archived ? "Unarchive" : "Archive"}
            onSelect={() => {
              close();
              onArchive();
            }}
          />
          <MenuSeparator />
          <MenuItem
            icon={<Trash2 size={14} className="text-red-500" />}
            label={<span className="text-red-600 dark:text-red-400">Delete</span>}
            onSelect={() => {
              close();
              onDelete();
            }}
          />
        </>
      )}
    </Menu>
  );
}

function VendorEditor({
  companyId,
  vendor,
  readOnly,
  onClose,
  onSaved,
}: {
  companyId: string;
  vendor: Vendor | null;
  /** Show the vendor without letting it change: the viewer has Read finance access. */
  readOnly: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = React.useState(vendor?.name ?? "");
  const [email, setEmail] = React.useState(vendor?.email ?? "");
  const [phone, setPhone] = React.useState(vendor?.phone ?? "");
  const [taxNumber, setTaxNumber] = React.useState(vendor?.taxNumber ?? "");
  const [currency, setCurrency] = React.useState(vendor?.currency ?? "USD");
  const [address, setAddress] = React.useState(vendor?.address ?? "");
  const [notes, setNotes] = React.useState(vendor?.notes ?? "");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = {
        name: name.trim(),
        email: email.trim(),
        phone: phone.trim(),
        taxNumber: taxNumber.trim(),
        currency: currency.trim().toUpperCase(),
        address,
        notes,
      };
      if (vendor) {
        await api.patch(`/api/companies/${companyId}/vendors/${vendor.slug}`, body);
      } else {
        await api.post(`/api/companies/${companyId}/vendors`, body);
      }
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={readOnly && vendor ? vendor.name : vendor ? `Edit ${vendor.name}` : "New vendor"}
      size="lg"
    >
      <form onSubmit={save} className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Input
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={120}
            readOnly={readOnly}
          />
        </div>
        <Input
          label="Email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          readOnly={readOnly}
        />
        <Input
          label="Phone"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          readOnly={readOnly}
        />
        <Input
          label="Tax / VAT number"
          value={taxNumber}
          onChange={(e) => setTaxNumber(e.target.value)}
          readOnly={readOnly}
        />
        <Input
          label="Default currency (ISO)"
          value={currency}
          onChange={(e) => setCurrency(e.target.value)}
          maxLength={3}
          readOnly={readOnly}
        />
        <div className="sm:col-span-2">
          <Textarea
            label="Address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            rows={3}
            readOnly={readOnly}
          />
        </div>
        <div className="sm:col-span-2">
          <Textarea
            label="Notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            readOnly={readOnly}
          />
        </div>
        {readOnly ? (
          <>
            <FinanceReadOnlyNote className="sm:col-span-2" />
            <div className="sm:col-span-2 flex justify-end pt-2">
              <Button type="button" variant="secondary" onClick={onClose}>
                Close
              </Button>
            </div>
          </>
        ) : (
          <>
            <FormError message={error} className="sm:col-span-2" />
            <div className="sm:col-span-2 flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" loading={busy} disabled={!name.trim()}>
                {vendor ? "Save" : "Create vendor"}
              </Button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
