import { z } from "zod";

export const CATEGORIES = [
  "meal",
  "transport",
  "accommodation",
  "equipment",
  "software",
  "services",
  "other",
] as const;

export type Category = (typeof CATEGORIES)[number];

// Facts the AI extracts from one document. The AI does not make the final decision.
export const FactsSchema = z.object({
  vendor: z.string().min(1),
  document_number: z.string(),
  currency: z.string().min(1),
  document_total: z.number(),
  line_items: z
    .array(
      z.object({
        description: z.string(),
        category: z.enum(CATEGORIES),
        amount: z.number(),
      }),
    )
    .min(1),
  is_client_meal: z.boolean(),
  client_name: z.string().nullable(),
  has_alcohol: z.boolean(),
  is_personal: z.boolean(),
  is_public_transport: z.boolean(),
  is_taxi: z.boolean(),
  taxi_business_purpose: z.enum(["business", "private", "unclear"]).nullable(),
  nights: z.number().int().positive().nullable(),
  business_purpose_clear: z.boolean(),
  summary: z.string().min(1),
});

export type Facts = z.infer<typeof FactsSchema>;
