import type { Result } from "./decision.js";

function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function toCsv(results: Result[]): string {
  const rows = results.map((r) => [r.id, r.category, r.amountEur.toFixed(2), r.decision, r.reasoning]);
  const header = ["id", "category", "amount_eur", "decision", "reasoning"];
  return [header, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\n") + "\n";
}
