# Expense AI Pipeline

A command-line pipeline that processes employee invoices and receipts. For each claim it determines
the expense category, the amount in EUR and a decision (`APPROVED`, `REJECTED` or `MANUAL_REVIEW`)
with a short explanation.

The project starts from my own starter template (Node.js + TypeScript, an OpenAI-compatible AI client
with Zod validation, Vitest), prepared before the assignment.

## How to run

Requirements: Node.js 24+ and a free Google Gemini API key.

```bash
npm install
cp .env.example .env      # then put your API key in .env
npm start
npm test
```
