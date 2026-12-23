import { loadClaims, loadPdfText } from "./load.js";

const CLAIMS_FILE = "data/claims.csv";
const DOCUMENTS_DIR = "data/documents";

async function main(): Promise<void> {
  const claims = await loadClaims(CLAIMS_FILE);
  for (const claim of claims) {
    const text = await loadPdfText(DOCUMENTS_DIR, claim.document);
    console.log(`id=${claim.id} ${claim.document}: ${text.length} characters`);
  }
  console.log(`Loaded ${claims.length} claims.`);
}

// Last safety net: the program reports the problem instead of crashing.
main().catch((error) => {
  console.error("Unexpected error:", error);
  process.exitCode = 1;
});
