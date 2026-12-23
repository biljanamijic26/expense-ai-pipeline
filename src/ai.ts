import dotenv from "dotenv";
import OpenAI from "openai";
import type { z } from "zod";

// Load AI_BASE_URL, AI_API_KEY and AI_MODEL from .env into process.env.
dotenv.config({ quiet: true });

const MAX_ATTEMPTS = 2; // first try + one retry when the answer is invalid
const REQUEST_INTERVAL_MS = 4_500; // keeps us under 15 requests per minute
const RETRY_DELAYS_MS = [5_000, 10_000, 20_000]; // waits after temporary errors

let client: OpenAI | undefined;
let lastRequestAt = 0;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function getModel(): string {
  return process.env.AI_MODEL || "gemini-flash-lite-latest";
}

// The client is created lazily (on first use), so importing this file
// never crashes, e.g. in tests or when .env is missing.
function getClient(): OpenAI {
  if (!client) {
    const apiKey = process.env.AI_API_KEY;
    if (!apiKey) {
      throw new Error("AI_API_KEY is missing. Copy .env.example to .env and set it.");
    }
    client = new OpenAI({
      baseURL: process.env.AI_BASE_URL,
      apiKey,
      timeout: 30_000, // 30 seconds per request
      maxRetries: 0, // retries are handled by withRetry() below
    });
  }
  return client;
}

// Rate limits (429), server errors (5xx, e.g. 503) and network errors or timeouts are temporary.
function isTemporary(error: unknown): boolean {
  if (error instanceof OpenAI.APIConnectionError) return true;
  const status = (error as { status?: number } | null)?.status;
  return status === 429 || (status !== undefined && status >= 500);
}

/** Runs a request and repeats it after a growing pause when the error is temporary. */
export async function withRetry<T>(request: () => Promise<T>, delays = RETRY_DELAYS_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request();
    } catch (error) {
      const delay = delays[attempt];
      if (delay === undefined || !isTemporary(error)) throw error;
      const status = (error as { status?: number }).status ?? "network error";
      console.warn(`[ai] temporary error (${status}), retrying in ${delay / 1000}s`);
      await sleep(delay);
    }
  }
}

// Waits until enough time has passed since the previous request, then sends this one.
async function sendRequest(system: string, user: string): Promise<string> {
  const openai = getClient();
  await sleep(Math.max(0, lastRequestAt + REQUEST_INTERVAL_MS - Date.now()));
  lastRequestAt = Date.now();

  const response = await openai.chat.completions.create({
    model: getModel(),
    temperature: 0, // as deterministic as possible
    response_format: { type: "json_object" },
    messages: [
      // JSON mode requires the word "JSON" in the prompt.
      { role: "system", content: `${system}\nRespond only with a valid JSON object.` },
      { role: "user", content: user },
    ],
  });
  return response.choices[0]?.message?.content ?? "";
}

/**
 * Ask the model for a JSON answer and validate it with a Zod schema.
 * If the answer is not valid JSON or does not match the schema,
 * we ask once more. If it is still invalid, we throw an error.
 */
export async function askJson<T>(system: string, user: string, schema: z.ZodType<T>): Promise<T> {
  let lastError = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const text = await withRetry(() => sendRequest(system, user));

    try {
      const data: unknown = JSON.parse(stripCodeFence(text));
      const result = schema.safeParse(data);
      if (result.success) {
        return result.data;
      }
      lastError = `schema mismatch: ${result.error.message}`;
    } catch {
      lastError = `not valid JSON: ${text.slice(0, 200)}`;
    }

    console.warn(`[ai] attempt ${attempt} returned an invalid answer (${lastError})`);
  }

  throw new Error(`AI returned an invalid answer after ${MAX_ATTEMPTS} attempts: ${lastError}`);
}

// Some models wrap JSON in ```json ... ``` even in JSON mode. Remove that.
function stripCodeFence(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
}
