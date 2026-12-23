import { describe, expect, it } from "vitest";
import { withRetry } from "../src/ai.js";
import { applyPolicy, decide, failedResult, findDuplicates, mainCategory } from "../src/decision.js";
import type { Category, Facts } from "../src/facts.js";
import { parseCsv, type Claim } from "../src/load.js";
import { toCsv } from "../src/output.js";

// Facts as the AI would return them, so no AI call is needed.
function facts(category: Category, amount: number, changes: Partial<Facts> = {}): Facts {
  return {
    vendor: "Test Vendor",
    document_number: "1/2026",
    currency: "EUR",
    document_total: amount,
    line_items: [{ description: "Item", category, amount }],
    is_client_meal: false,
    client_name: null,
    has_alcohol: false,
    is_personal: false,
    is_public_transport: false,
    is_taxi: false,
    taxi_business_purpose: null,
    nights: null,
    business_purpose_clear: true,
    summary: "Test expense",
    ...changes,
  };
}

function claim(amountEur: number): Claim {
  return { id: "1", employee: "Ana", submittedDate: "2026-12-01", amountEur, description: "Test", document: "a.pdf" };
}

// Applies the policy to a claim whose amount matches the document.
const decisionFor = (f: Facts, duplicateIds: string[] = []) =>
  applyPolicy(claim(f.document_total), f, duplicateIds).decision;

describe("limits", () => {
  const client = { is_client_meal: true, client_name: "Beta Ltd" };
  const noName = { is_client_meal: true, client_name: null };

  it.each([
    ["meal at the limit", facts("meal", 30), "APPROVED"],
    ["meal over the limit", facts("meal", 30.01), "REJECTED"],
    ["client meal at the limit", facts("meal", 80, client), "APPROVED"],
    ["client meal over the limit", facts("meal", 80.01, client), "REJECTED"],
    ["client meal over 30 without a name", facts("meal", 50, noName), "MANUAL_REVIEW"],
    ["client meal under 30 without a name", facts("meal", 25, noName), "APPROVED"],
    ["accommodation at the limit", facts("accommodation", 240, { nights: 2 }), "APPROVED"],
    ["accommodation over the limit", facts("accommodation", 300, { nights: 2 }), "REJECTED"],
    ["accommodation with unknown nights", facts("accommodation", 100), "MANUAL_REVIEW"],
    ["equipment at exactly 200", facts("equipment", 200), "APPROVED"],
    ["equipment over 200", facts("equipment", 200.01), "MANUAL_REVIEW"],
    ["software over 200", facts("software", 480), "MANUAL_REVIEW"],
    ["services under 200", facts("services", 120), "APPROVED"],
    ["other", facts("other", 10), "MANUAL_REVIEW"],
  ])("%s", (_name, f, expected) => {
    expect(decisionFor(f)).toBe(expected);
  });
});

describe("transport", () => {
  it("always approves public transport, even without a stated purpose", () => {
    expect(decisionFor(facts("transport", 30, { is_public_transport: true, business_purpose_clear: false }))).toBe("APPROVED");
  });

  it.each([
    ["business", "APPROVED"],
    ["private", "REJECTED"],
    ["unclear", "MANUAL_REVIEW"],
  ] as const)("taxi with %s purpose -> %s", (purpose, expected) => {
    expect(decisionFor(facts("transport", 12, { is_taxi: true, taxi_business_purpose: purpose }))).toBe(expected);
  });
});

describe("general rules", () => {
  it("sends a credit note to review", () => {
    expect(decisionFor(facts("equipment", -20))).toBe("MANUAL_REVIEW");
  });

  it("sends a duplicate to review and names the other claim", () => {
    const verdict = applyPolicy(claim(18), facts("meal", 18), ["23"]);
    expect(verdict.decision).toBe("MANUAL_REVIEW");
    expect(verdict.reason).toContain("claim 23");
  });

  it("sends an amount mismatch to review", () => {
    const verdict = applyPolicy(claim(30), facts("transport", 10, { is_public_transport: true }), []);
    expect(verdict.decision).toBe("MANUAL_REVIEW");
  });

  it("sends line items that do not match the total to review", () => {
    const f = facts("meal", 20, { line_items: [{ description: "Soup", category: "meal", amount: 5 }] });
    expect(decisionFor(f)).toBe("MANUAL_REVIEW");
  });

  it("sends a foreign currency to review", () => {
    expect(decisionFor(facts("meal", 20, { currency: "USD" }))).toBe("MANUAL_REVIEW");
  });

  it("rejects alcohol and personal expenses", () => {
    expect(decisionFor(facts("meal", 22, { has_alcohol: true }))).toBe("REJECTED");
    expect(decisionFor(facts("equipment", 90, { is_personal: true }))).toBe("REJECTED");
  });

  it("sends an unclear business purpose to review", () => {
    expect(decisionFor(facts("services", 60, { business_purpose_clear: false }))).toBe("MANUAL_REVIEW");
  });
});

describe("documents with several categories", () => {
  const hotelBill = facts("accommodation", 140, {
    nights: 1,
    line_items: [
      { description: "Room", category: "accommodation", amount: 110 },
      { description: "Dinner", category: "meal", amount: 20 },
      { description: "Parking", category: "transport", amount: 10 },
    ],
  });

  it("uses the category with the largest total", () => {
    expect(mainCategory(hotelBill)).toBe("accommodation");
    // Two smaller software items together outweigh one equipment item.
    const mixed = facts("software", 160, {
      line_items: [
        { description: "Mouse", category: "equipment", amount: 60 },
        { description: "License A", category: "software", amount: 50 },
        { description: "License B", category: "software", amount: 50 },
      ],
    });
    expect(mainCategory(mixed)).toBe("software");
  });

  it("applies each limit only to its own items", () => {
    expect(decisionFor(hotelBill)).toBe("APPROVED");
  });
});

describe("findDuplicates", () => {
  it("finds the same text, or the same vendor and document number", () => {
    const duplicates = findDuplicates([
      { id: "1", text: "Receipt A" },
      { id: "2", text: "receipt  a" },
      { id: "3", text: "Scan 1", vendor: "Shop", documentNumber: "7/2026" },
      { id: "4", text: "Scan 2", vendor: "SHOP", documentNumber: "7/2026" },
      { id: "5", text: "Scan 3", vendor: "Other shop", documentNumber: "7/2026" },
    ]);
    expect(duplicates.get("1")).toEqual(["2"]);
    expect(duplicates.get("2")).toEqual(["1"]);
    expect(duplicates.get("3")).toEqual(["4"]);
    expect(duplicates.get("5")).toEqual([]);
  });
});

describe("output and input", () => {
  it("builds a result with a rounded amount and readable reasoning", () => {
    expect(decide(claim(24.8), facts("meal", 24.8), [])).toEqual({
      id: "1",
      category: "meal",
      amountEur: 24.8,
      decision: "APPROVED",
      reasoning: "Test expense. Within the policy: the meal costs 24.80 EUR (limit 30.00 EUR).",
    });
  });

  it("parses quoted CSV fields", () => {
    expect(parseCsv('id,description\r\n1,"Lunch, ""Beta"" Ltd"\r\n')).toEqual([
      ["id", "description"],
      ["1", 'Lunch, "Beta" Ltd'],
    ]);
  });
});

describe("errors", () => {
  // Fails with the given HTTP status a number of times, then succeeds.
  function failing(status: number, times: number) {
    let calls = 0;
    const request = async () => {
      calls++;
      if (calls <= times) throw Object.assign(new Error("API error"), { status });
      return "ok";
    };
    return { request, calls: () => calls };
  }

  it.each([429, 503])("retries after a temporary %i error", async (status) => {
    const api = failing(status, 2);
    expect(await withRetry(api.request, [0, 0, 0])).toBe("ok");
    expect(api.calls()).toBe(3);
  });

  it("gives up after the last delay", async () => {
    const api = failing(429, 10);
    await expect(withRetry(api.request, [0, 0, 0])).rejects.toThrow("API error");
    expect(api.calls()).toBe(4);
  });

  it("does not retry a permanent error such as an invalid key", async () => {
    const api = failing(401, 1);
    await expect(withRetry(api.request, [0, 0, 0])).rejects.toThrow("API error");
    expect(api.calls()).toBe(1);
  });

  it("sends a claim to review when the AI fails, and escapes the CSV", () => {
    const result = failedResult(claim(18), "AI extraction failed");
    expect(result).toMatchObject({ decision: "MANUAL_REVIEW", amountEur: 18 });
    expect(toCsv([result])).toBe(
      "id,category,amount_eur,decision,reasoning\n" +
        "1,other,18.00,MANUAL_REVIEW,\"AI extraction failed: check the category, the amount and the policy rules on the document by hand.\"\n",
    );
  });
});
