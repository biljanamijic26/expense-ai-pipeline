import { writeFile } from "node:fs/promises";
import { decide, failedResult, findDuplicates, type Result } from "./decision.js";
import { extractFacts } from "./extract.js";
import type { Facts } from "./facts.js";
import { loadClaims, loadPdfText, type Claim } from "./load.js";
import { toCsv } from "./output.js";

const CLAIMS_FILE = "data/claims.csv";
const DOCUMENTS_DIR = "data/documents";
const RESULTS_FILE = "results.csv";

type ProcessedClaim = { claim: Claim; text: string; facts?: Facts; error?: string };

// Reads one document and extracts its facts. A failure is saved, never thrown.
async function processClaim(claim: Claim): Promise<ProcessedClaim> {
  let text = "";
  try {
    text = await loadPdfText(DOCUMENTS_DIR, claim.document);
    if (!text) throw new Error("the PDF contains no text");
  } catch (error) {
    console.warn(`[pdf] id=${claim.id}: ${(error as Error).message}`);
    return { claim, text, error: "The PDF document could not be read" };
  }
  try {
    return { claim, text, facts: await extractFacts(claim, text) };
  } catch (error) {
    console.warn(`[ai] id=${claim.id}: ${(error as Error).message}`);
    return { claim, text, error: "AI extraction failed" };
  }
}

// Usage:
//   npm start            -> all claims, saved to results.csv
//   npm start -- 1 17 33 -> only these claim ids, printed but not saved
async function main(): Promise<void> {
  const ids = process.argv.slice(2);
  const allClaims = await loadClaims(CLAIMS_FILE);
  const claims = ids.length > 0 ? allClaims.filter((claim) => ids.includes(claim.id)) : allClaims;

  // Step 1: extract facts, one claim at a time because of the API rate limit.
  const processed: ProcessedClaim[] = [];
  for (const claim of claims) {
    const item = await processClaim(claim);
    processed.push(item);
    console.log(`[${processed.length}/${claims.length}] id=${claim.id} ${item.error ?? "facts extracted"}`);
  }

  // Step 2: decide. This comes after all extractions, because duplicates need every document.
  const duplicates = findDuplicates(
    processed.map(({ claim, text, facts }) => ({
      id: claim.id,
      text,
      vendor: facts?.vendor,
      documentNumber: facts?.document_number,
    })),
  );
  const results: Result[] = processed.map(({ claim, facts, error }) =>
    facts
      ? decide(claim, facts, duplicates.get(claim.id) ?? [])
      : failedResult(claim, error ?? "Processing failed"),
  );

  console.log("\nDecisions:");
  for (const r of results) {
    console.log(`id=${r.id} ${r.decision} ${r.category} ${r.amountEur.toFixed(2)} EUR - ${r.reasoning}`);
  }

  if (ids.length > 0) {
    console.log(`\nPartial run: ${RESULTS_FILE} was not changed.`);
    return;
  }
  await writeFile(RESULTS_FILE, toCsv(results));
  console.log(`\nSaved ${results.length} results to ${RESULTS_FILE}.`);
}

// Last safety net: the program reports the problem instead of crashing.
main().catch((error) => {
  console.error("Unexpected error:", error);
  process.exitCode = 1;
});
