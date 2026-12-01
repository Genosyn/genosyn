/**
 * The Revenue account page's Account facts panel against a deterministic API
 * fixture: the current sheet, History, adding a fact and removing one.
 */
import React from "react";
import { createRoot } from "react-dom/client";
import { DialogProvider } from "../client/components/ui/Dialog";
import { ThemeProvider } from "../client/components/Theme";
import { AccountFactsPanel } from "../client/components/revenue/AccountFactsPanel";
import "../client/styles/index.css";

function Harness() {
  return (
    <ThemeProvider>
      <DialogProvider>
        <main className="min-h-screen bg-slate-50 p-4 dark:bg-slate-950 sm:p-8">
          <div className="mx-auto max-w-4xl">
            <AccountFactsPanel companyId="company" accountId="account" />
          </div>
        </main>
      </DialogProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
