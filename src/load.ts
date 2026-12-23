import { readFile } from "node:fs/promises";
import path from "node:path";
import { extractText } from "unpdf";

export type Claim = {
  id: string;
  employee: string;
  submittedDate: string;
  amountEur: number;
  description: string;
  document: string; // PDF file name
};

const COLUMNS = ["id", "employee", "submitted_date", "amount_eur", "description", "document"];

/** Small CSV parser: supports quoted fields, escaped quotes ("") and commas inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, ""); // Excel adds a BOM

  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') {
        field += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((value) => value.trim() !== ""));
}

export async function loadClaims(file: string): Promise<Claim[]> {
  const [header, ...rows] = parseCsv(await readFile(file, "utf8"));
  if (header?.join(",") !== COLUMNS.join(",")) {
    throw new Error(`${file} must have the columns: ${COLUMNS.join(", ")}`);
  }
  return rows.map((row) => ({
    id: row[0] ?? "",
    employee: row[1] ?? "",
    submittedDate: row[2] ?? "",
    amountEur: Number(row[3] || NaN), // an empty amount is invalid, not 0
    description: row[4] ?? "",
    document: row[5] ?? "",
  }));
}

export async function loadPdfText(folder: string, fileName: string): Promise<string> {
  // basename() keeps the path inside the documents folder.
  const data = await readFile(path.join(folder, path.basename(fileName)));
  const { text } = await extractText(new Uint8Array(data), { mergePages: true });
  return text.trim();
}
