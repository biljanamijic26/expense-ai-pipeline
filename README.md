# Expense AI Pipeline

A command-line pipeline that processes employee invoices and receipts. For each claim it determines
the expense category, the amount in EUR and a decision (`APPROVED`, `REJECTED` or `MANUAL_REVIEW`)
with a short explanation, and saves everything to `results.csv`.

**The main idea: the AI reads the document and extracts facts, and plain code applies the expense policy.**

The project starts from my own starter template (Node.js + TypeScript, an OpenAI-compatible AI client
with Zod validation, Vitest), prepared before the assignment.

## How to run

Requirements: Node.js 24+ and a free Google Gemini API key.

1. Install the dependencies:
   ```bash
   npm install
   ```
2. Set the API key: create a key at [aistudio.google.com/api-keys](https://aistudio.google.com/api-keys),
   copy `.env.example` to `.env` and set `AI_API_KEY` in it. `.env` is ignored by git.
   ```bash
   cp .env.example .env
   ```
3. Put the 40 PDF files in `data/documents/`. They are not in the repository; `data/claims.csv` is.
4. Run:
   ```bash
   npm start                 # all claims, writes results.csv (about 3-4 minutes the first time)
   npm start -- 1 17 33      # only these claim ids, printed but not saved
   npm test                  # unit tests, no API key needed
   ```

AI answers are cached in `cache/`, so a second run takes seconds and uses no API requests.
Delete the folder to ask the AI again.

## AI model

Google Gemini, `gemini-flash-lite-latest`, through its OpenAI-compatible API.

- It is free, and its limits (about 15 requests per minute and 500 per day) are enough for 40 documents.
  Larger Flash models allow only about 20 free requests per day.
- Reading facts from a short text is a simple task, so a small and fast model is enough.
- The provider is set only in `.env`. `.env.example` also has the settings for Groq as a manual backup.

## How the pipeline arrives at its results

1. **Load:** read `claims.csv` and extract the text of each PDF with `unpdf`.
2. **Extract (AI):** one request per claim, with the document text and the claim description. The employee's
   name is not sent. The model returns JSON facts: vendor, document number, total, currency, line items with a
   category each, number of nights, and answers to questions such as "is there alcohol?", "is it personal?",
   "is the business purpose clear?".
3. **Validate:** the JSON is checked with a Zod schema.
4. **Find duplicates (code):** the same text, or the same vendor and document number.
5. **Decide (code):** the policy rules run in a fixed order and the first match decides.
6. **Save:** the category, amount, decision and reasoning go to `results.csv`. The reasoning is the AI's
   one-sentence summary plus the rule that decided.

| Decided by the AI                                   | Decided by code                                       |
| --------------------------------------------------- | ----------------------------------------------------- |
| What was bought and the category of each line item  | The category with the largest total                   |
| Alcohol, personal items, meal with a client         | Limits, credit notes, duplicates, amount mismatch     |
| Whether the business purpose is clear and plausible | The final decision and what the reviewer should check |

The AI is used where text must be understood, for example "taxi to meetng with cleint", or a claim for a "headset"
whose receipt shows a video game. Limits and sums are in code because they must be exact, predictable and testable.

### Order of the rules

1. Credit note, duplicate, currency other than EUR, amount mismatch, or line items that do not add up: `MANUAL_REVIEW`
2. Alcohol or a personal expense: `REJECTED`
3. Private taxi: `REJECTED`. Unclear taxi or unclear business purpose: `MANUAL_REVIEW`
4. Limits: a meal or accommodation over the limit is `REJECTED`; equipment, software and services over 200 EUR are `MANUAL_REVIEW`
5. Cases the policy does not cover: `MANUAL_REVIEW`
6. Everything else: `APPROVED`

### Rate limits and errors

- Requests are sent one at a time, at least 4.5 seconds apart, which stays under 15 per minute.
- Temporary errors (429, 5xx, network errors, timeouts) are retried after 5, 10 and 20 seconds.
- An invalid AI answer is requested once more.
- If a document still cannot be processed, the claim becomes `MANUAL_REVIEW` ("AI extraction failed") and the
  pipeline continues with the next one.
- A cached answer is used only if the model, the prompt and the input are unchanged.

### Project structure

| File              | Purpose                                          |
| ----------------- | ------------------------------------------------ |
| `src/index.ts`    | Runs the pipeline from start to end              |
| `src/load.ts`     | Reads the CSV and the PDF text                   |
| `src/ai.ts`       | AI client: rate limiting, retry, JSON validation |
| `src/extract.ts`  | Prompt and cache                                 |
| `src/facts.ts`    | Schema of the facts the AI must return           |
| `src/decision.ts` | The expense policy and duplicate detection       |
| `src/output.ts`   | Writes the CSV                                   |

## Assumptions

The assignment does not say what happens in these cases, so I chose:

- **Over the limit:** a meal or accommodation over its limit is rejected.
- **Several categories in one document:** each limit applies only to its own line items. A hotel bill of 140 EUR with a
  110 EUR room, dinner and parking is within the 120 EUR per night limit. Equipment, software and services share
  one 200 EUR limit per document.
- **Amount mismatch and unclear purpose** go to manual review, because the employee may be able to explain them.
- **Alcohol or personal items** reject the whole claim, not only that line item.
- **Client meal without the client's name:** up to 30 EUR it is approved as a normal meal, over 30 EUR it goes to review.
- **Public transport** is always approved, so it does not need a stated purpose. Duplicates and wrong amounts are still checked.
- **A taxi at a time that does not fit the stated reason** (a "business meeting" at 03:10 on a Saturday) goes to review.
- **Duplicates:** all copies go to review, not only the later one.
- **`amount_eur`** is the amount on the document, not in the claim. If the document could not be read, it is the claimed amount.
- The documents are text PDFs in EUR. Scanned documents would need OCR, and without text they go to manual review.

## Preventing regressions

This is a description only; it is not implemented. The unit tests already protect the policy rules, but not the prompt or the model.
For those I would:

1. Keep a **golden set**: the documents with the expected category, amount and decision, checked by a person, plus
   the expected key facts (alcohol, personal, nights and so on).
2. After every change of the prompt or model, run the pipeline on this set **without the cache** and compare the results
   field by field. Reasoning text is not compared, because its wording changes.
3. **Fail the check in CI** if any amount or decision changes. The most serious error is a wrong `APPROVED`, so it is
   reported separately. An intended change means updating the golden set in the same pull request, so it is reviewed.
4. Run the set several times to find unstable answers, and pin an exact model version, because `-latest` can change without notice.
5. Add every mistake found in real use to the set, along with new difficult cases.

## What I would improve with more time

- Implement the golden set comparison described above.
- Send scanned documents and photos to a model that reads images.
- Compare the extracted total with the `TOTAL` line in the text, as a second check of the AI.
- Move the policy limits to a configuration file, so they can change without changing code.
- Stop early when the daily API quota is used up, and switch to the backup provider automatically.
- Convert other currencies with the exchange rate on the document date.
- A simple screen where a reviewer sees the document next to the decision.
