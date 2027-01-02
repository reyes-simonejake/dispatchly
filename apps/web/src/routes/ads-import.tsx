import { AD_SPEND_WRITE_ROLES, ImportAdSpendInput, type ImportAdSpendResult } from "@dispatchly/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleCheck, Download, FileSpreadsheet, FileUp } from "lucide-react";
import { type DragEvent, useRef, useState } from "react";
import { Link } from "react-router";
import { ApiError, sameSession } from "@/api/client";
import { insights } from "@/api/insights";
import { InsightGate } from "@/components/dashboard/insight-page";
import { type Column, ReportTable } from "@/components/dashboard/report-table";
import { PageHeader } from "@/components/page-header";
import { PermissionDenied } from "@/components/states/states";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { AD_FILE_MAX_BYTES, type FileRow, inParts, readAdSpendFile } from "@/lib/ad-spend-csv";
import { downloadCsv } from "@/lib/csv";
import { formatMoney } from "@/lib/format";
import { addDays, reportToday } from "@/lib/insight-period";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

const PREVIEW_ROWS = 50;

interface Loaded {
  name: string;
  rows: FileRow[];
}

/** What the server said about rows of a part that it refused. */
interface Refusal {
  message: string;
  /** How many rows had already been saved by earlier parts. */
  saved: number;
  byLine: Map<number, string>;
}

const COLUMNS: Column<FileRow>[] = [
  { key: "line", header: "Line", width: "9%", cell: (r) => r.line, sort: (r) => r.line },
  { key: "campaign", header: "Campaign", width: "26%", cell: (r) => <span className="break-words">{r.campaign || "Empty"}</span>, sort: (r) => r.campaign },
  { key: "day", header: "Day", width: "15%", cell: (r) => r.day || "Empty", sort: (r) => r.day },
  { key: "cost", header: "Cost", align: "right", width: "15%", cell: (r) => (r.row ? formatMoney(r.row.amountMinor) : r.cost || "Empty"), sort: (r) => r.row?.amountMinor ?? null },
  {
    key: "check",
    header: "Check",
    cell: (r) =>
      r.errors.length === 0 ? (
        <Status tone="done" label="Ready" />
      ) : (
        <span data-wide className="grid justify-items-start gap-1">
          <Status tone="actNow" label="Fix this" />
          {r.errors.map((e) => (
            <span key={e} className="text-xs">
              {e}
            </span>
          ))}
        </span>
      ),
    sort: (r) => r.errors.length,
  },
];
/** The same rows as a file, so problems can be fixed in a spreadsheet. */
const FILE_COLUMNS: Column<FileRow>[] = COLUMNS.map((c) =>
  c.key === "check"
    ? { ...c, csvHeader: ["Problem"], csv: (r) => [r.errors.join(" ")] }
    : { ...c, csv: (r) => [c.key === "line" ? r.line : c.key === "campaign" ? r.campaign : c.key === "day" ? r.day : r.cost] },
);

function ImportScreen() {
  const { persona } = useSession();
  const queryClient = useQueryClient();
  const now = useNow();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [sent, setSent] = useState(0);
  const [over, setOver] = useState(false);

  const send = useMutation({
    mutationFn: async (rows: FileRow[]): Promise<ImportAdSpendResult> => {
      const total = { added: 0, replaced: 0 };
      let done = 0;
      const same = sameSession();
      for (const part of inParts(rows, (r) => r.row)) {
        // Whoever comes next must not send the rest of this person's file.
        if (!same()) break;
        try {
          const result = await insights.importAdSpend(ImportAdSpendInput.parse({ rows: part.map((r) => r.row) }));
          total.added += result.added;
          total.replaced += result.replaced;
        } catch (error) {
          const byLine = new Map<number, string>();
          for (const f of error instanceof ApiError ? error.fields : []) {
            const at = /^rows\.(\d+)/.exec(f.path);
            const row = at ? part[Number(at[1])] : undefined;
            if (row) byLine.set(row.line, f.message);
          }
          setRefusal({ message: error instanceof Error ? error.message : "Something went wrong.", saved: done, byLine });
          throw error;
        }
        done += part.length;
        setSent(done);
      }
      return total;
    },
    // Whatever was saved, even by a file that stopped half way, changes the ad figures.
    onSettled: () => queryClient.invalidateQueries({ queryKey: [persona.id, "dashboard"] }),
  });

  const clear = () => {
    send.reset();
    setRefusal(null);
    setProblem(null);
    setSent(0);
    setFile(null);
  };

  const read = async (chosen: File | undefined) => {
    if (!chosen) return;
    clear();
    if (chosen.size > AD_FILE_MAX_BYTES) return setProblem("That file is bigger than 1 MB. Send it in smaller files.");
    const parsed = readAdSpendFile(await chosen.text());
    if (parsed.ok) setFile({ name: chosen.name, rows: parsed.rows });
    else setProblem(parsed.problem);
  };

  const sample = () => {
    const day = (ago: number) => addDays(reportToday(now), -ago);
    downloadCsv(
      "ad-costs-sample.csv",
      ["campaign", "day", "cost", "impressions", "clicks"],
      [
        ["deep-clean-spring", day(2), "612.50", 2350, 96],
        ["deep-clean-spring", day(1), "598.00", 2290, 91],
        ["move-out-offer", day(2), "287.75", 2610, 38],
        ["move-out-offer", day(1), "301.20", 2742, 41],
      ],
    );
  };

  const rows = (file?.rows ?? []).map((r) => {
    const refused = refusal?.byLine.get(r.line);
    return refused ? { ...r, errors: [refused] } : r;
  });
  const bad = rows.filter((r) => r.errors.length > 0);
  const total = rows.reduce((s, r) => s + (r.row?.amountMinor ?? 0), 0);
  // Problems first, so they are seen without scrolling.
  const preview = [...bad, ...rows.filter((r) => r.errors.length === 0)].slice(0, PREVIEW_ROWS);

  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    if (!send.isPending) void read(e.dataTransfer.files[0]);
  };

  return (
    <>
      <PageHeader
        title="Add ad costs"
        description="Bring in what your ads cost each day, from a CSV file, so the dashboard can say what each one earned."
        actions={
          <Button asChild variant="outline" className="h-10 rounded-full bg-card px-4">
            <Link to="/dashboard/ads">
              <ArrowLeft aria-hidden />
              Back to ads
            </Link>
          </Button>
        }
      />

      {send.isSuccess ? (
        <section role="status" className="surface-card grid justify-items-center gap-4 px-5 py-14 text-center">
          <span aria-hidden className="grid size-14 place-items-center rounded-full bg-primary text-primary-foreground">
            <CircleCheck className="size-7" />
          </span>
          <h2 className="text-2xl font-normal tracking-tight">
            {send.data.added} {send.data.added === 1 ? "day" : "days"} added, {send.data.replaced} replaced
          </h2>
          <p className="max-w-md text-sm text-muted-foreground">
            A day that was already there is replaced, not added twice, so it is safe to send the same file again.
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            <Button asChild variant="ink" className="h-10 rounded-full px-4">
              <Link to="/dashboard/ads">See the ad results</Link>
            </Button>
            <Button variant="outline" className="h-10 rounded-full bg-card px-4" onClick={clear}>
              Add another file
            </Button>
          </div>
        </section>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={drop}
              className={cn("surface-card grid content-center justify-items-center gap-3 border-2 border-dashed border-border p-8 text-center transition-colors", over && "border-foreground bg-accent-soft")}
            >
              <span aria-hidden className="grid size-14 place-items-center rounded-2xl bg-muted">
                {file ? <FileSpreadsheet className="size-6" /> : <FileUp className="size-6" />}
              </span>
              <p className="text-lg break-all">{file ? file.name : "Drop your CSV file here"}</p>
              <p className="text-sm text-muted-foreground">
                {file ? `${rows.length} ${rows.length === 1 ? "row" : "rows"} read on this computer. Nothing is sent until you say so.` : "Or choose it from your computer. It is read here first, and you see every row before anything is sent."}
              </p>
              <input
                ref={input}
                id="ad-file"
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                tabIndex={-1}
                aria-label="Ad cost file"
                onChange={(e) => {
                  void read(e.target.files?.[0]);
                  // So that choosing the same file again, after fixing it, is noticed.
                  e.target.value = "";
                }}
              />
              <Button variant={file ? "outline" : "ink"} className="h-10 rounded-full px-4" disabled={send.isPending} onClick={() => input.current?.click()}>
                {file ? "Choose another file" : "Choose a file"}
              </Button>
              {problem ? (
                <p role="alert" className="rounded-2xl bg-accent-soft px-4 py-2 text-sm font-medium">
                  {problem}
                </p>
              ) : null}
            </div>
            <section aria-labelledby="file-help" className="surface-card grid content-start gap-4 p-5 sm:p-6">
              <h2 id="file-help" className="text-lg font-normal">
                What goes in the file
              </h2>
              <dl className="grid gap-2.5 text-sm">
                {[
                  ["campaign", "The campaign name in your ad links (utm_campaign)."],
                  ["day", "Written 2026-12-05: year, month, day."],
                  ["cost", "Pesos with a dot for centavos, like 1250.50."],
                  ["impressions, clicks", "Optional whole numbers."],
                ].map(([term, text]) => (
                  <div key={term} className="grid gap-0.5">
                    <dt className="font-medium">{term}</dt>
                    <dd className="text-muted-foreground">{text}</dd>
                  </div>
                ))}
              </dl>
              <p className="text-sm text-muted-foreground">The first line names these columns and no others. Every row needs all of them, so keep the commas for empty ones. Semicolons work too.</p>
              <Button variant="outline" className="h-10 justify-self-start rounded-full bg-card px-4" onClick={sample}>
                <Download aria-hidden />
                Download a sample file
              </Button>
            </section>
          </div>

          {file ? (
            <section aria-labelledby="check-rows" className="surface-card grid gap-4 p-5 sm:p-6">
              <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="grid gap-1">
                  <h2 id="check-rows" className="text-lg font-normal">
                    Check before adding
                  </h2>
                  <p aria-live="polite" className="text-sm text-muted-foreground">
                    {bad.length === 0
                      ? `All ${rows.length} rows are ready: ${formatMoney(total)} of ad costs.`
                      : `${bad.length} of ${rows.length} rows need fixing. Fix them in the file and choose it again.`}
                  </p>
                </div>
                <Button variant="ink" className="h-10 rounded-full px-5" disabled={bad.length > 0 || send.isPending} onClick={() => send.mutate(rows)}>
                  {send.isPending ? "Adding…" : `Add ${rows.length} ${rows.length === 1 ? "row" : "rows"}`}
                </Button>
              </header>
              {send.isPending && inParts(rows, (r) => r.row).length > 1 ? (
                <div className="grid gap-1.5">
                  <Progress value={(sent / rows.length) * 100} aria-label="Rows added" />
                  <p className="text-xs text-muted-foreground nums">
                    {sent} of {rows.length} rows added
                  </p>
                </div>
              ) : null}
              {send.isError ? (
                <div role="alert" className="grid gap-1 rounded-2xl bg-accent-soft px-4 py-3 text-sm">
                  <p className="font-medium">{refusal?.message ?? send.error.message}</p>
                  <p>
                    {refusal?.saved
                      ? `The first ${refusal.saved} rows were saved. Fix the rest and send the file again: rows already saved are only replaced.`
                      : refusal?.byLine.size
                        ? "Nothing was added. The rows to fix are at the top of the list."
                        : "Nothing was added. Try again."}
                  </p>
                </div>
              ) : null}
              <ReportTable
                caption="Rows in the file"
                columns={bad.length ? FILE_COLUMNS : COLUMNS}
                rows={preview}
                rowKey={(r) => String(r.line)}
                csvName="ad-cost-rows-to-check.csv"
              />
              {rows.length > PREVIEW_ROWS ? (
                <p className="text-xs text-muted-foreground">
                  Showing {PREVIEW_ROWS} of {rows.length} rows, ones to fix first.
                </p>
              ) : null}
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

function OwnerOnly() {
  const { persona } = useSession();
  if (AD_SPEND_WRITE_ROLES.includes(persona.role)) return <ImportScreen />;
  return (
    <>
      <PageHeader title="Add ad costs" />
      <PermissionDenied what="adding ad costs" />
    </>
  );
}

export default function AdsImportRoute() {
  return (
    <InsightGate>
      <OwnerOnly />
    </InsightGate>
  );
}
