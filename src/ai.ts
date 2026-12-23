import dotenv from "dotenv";
import OpenAI from "openai";
import type { z } from "zod";

// Load AI_BASE_URL, AI_API_KEY and AI_MODEL from .env into process.env.
dotenv.config({ quiet: true });

const MAX_ATTEMPTS = 2; // first try + one retry when the answer is invalid

let client: OpenAI | undefined;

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
      timeout: 20_000, // 20 seconds per request
      maxRetries: 2, // the SDK retries network errors, 429 and 5xx by itself
    });
  }
  return client;
}

/**
 * Ask the model for a JSON answer and validate it with a Zod schema.
 * If the answer is not valid JSON or does not match the schema,
 * we ask once more. If it is still invalid, we throw an error.
 */
export async function askJson<T>(system: string, user: string, schema: z.ZodType<T>): Promise<T> {
  let lastError = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const response = await getClient().chat.completions.create({
      model: process.env.AI_MODEL ?? "gemini-flash-lite-latest",
      temperature: 0, // as deterministic as possible
      response_format: { type: "json_object" },
      messages: [
        // JSON mode requires the word "JSON" in the prompt.
        { role: "system", content: `${system}\nRespond only with a valid JSON object.` },
        { role: "user", content: user },
      ],
    });

    const text = response.choices[0]?.message?.content ?? "";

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
