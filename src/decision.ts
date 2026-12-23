import type { Category, Facts } from "./facts.js";
import type { Claim } from "./load.js";

// Expense policy limits in EUR.
const MEAL_LIMIT = 30;
const CLIENT_MEAL_LIMIT = 80;
const ACCOMMODATION_LIMIT_PER_NIGHT = 120;
const PURCHASE_LIMIT = 200; // equipment, software and services

export type Decision = "APPROVED" | "REJECTED" | "MANUAL_REVIEW";
export type Verdict = { decision: Decision; reason: string };
export type Result = {
  id: string;
  category: Category;
  amountEur: number;
  decision: Decision;
  reasoning: string;
};

const approve = (reason: string): Verdict => ({ decision: "APPROVED", reason });
const reject = (reason: string): Verdict => ({ decision: "REJECTED", reason });
const review = (reason: string): Verdict => ({ decision: "MANUAL_REVIEW", reason });

// Money is compared in whole cents, because 0.1 + 0.2 !== 0.3 in floating point.
const cents = (amount: number): number => Math.round(amount * 100);
const eur = (amount: number): string => `${amount.toFixed(2)} EUR`;

function totalFor(facts: Facts, ...categories: Category[]): number {
  const sum = facts.line_items
    .filter((item) => categories.includes(item.category))
    .reduce((total, item) => total + cents(item.amount), 0);
  return sum / 100;
}

/** The category with the largest total amount across all line items. */
export function mainCategory(facts: Facts): Category {
  let best: Category = "other";
  let bestTotal = -1;
  for (const { category } of facts.line_items) {
    const total = Math.abs(totalFor(facts, category)); // credit notes are negative
    if (total > bestTotal) {
      best = category;
      bestTotal = total;
    }
  }
  return best;
}

/** Applies the expense policy. The first rule that matches decides. */
export function applyPolicy(claim: Claim, facts: Facts, duplicateIds: string[]): Verdict {
  const total = facts.document_total;
  const category = mainCategory(facts);

  // 1. Problems with the document itself: a person must look at it.
  if (total < 0 || claim.amountEur < 0) {
    return review("This is a credit note: check which original expense it refunds and that it is booked correctly.");
  }
  if (duplicateIds.length > 0) {
    return review(`The same document was also submitted in claim ${duplicateIds.join(", ")}: check which claim is valid and that it is paid only once.`);
  }
  if (facts.currency.toUpperCase() !== "EUR") {
    return review(`The document is in ${facts.currency}, not EUR: check the exchange rate and the amount in EUR.`);
  }
  if (cents(claim.amountEur) !== cents(total)) {
    return review(`The claim says ${eur(claim.amountEur)} but the document says ${eur(total)}: check the correct amount with the employee.`);
  }
  const itemsTotal = facts.line_items.reduce((sum, item) => sum + cents(item.amount), 0);
  if (itemsTotal !== cents(total)) {
    return review(`The line items add up to ${eur(itemsTotal / 100)} but the total is ${eur(total)}: check the items on the document.`);
  }

  // 2. Expenses that are never reimbursed.
  if (facts.has_alcohol) return reject("The document contains alcohol, which is not reimbursed.");
  if (facts.is_personal) return reject("This is a personal expense, which is not reimbursed.");

  // 3. Business purpose.
  if (facts.is_taxi && facts.taxi_business_purpose === "private") {
    return reject("A taxi is reimbursed only for business rides.");
  }
  if (facts.is_taxi && facts.taxi_business_purpose !== "business") {
    return review("It is not clear that this taxi ride was for business: check the time, the route and the reason for the ride.");
  }
  // Public transport is always approved, so it does not need a stated purpose.
  const isPublicTransport = category === "transport" && facts.is_public_transport;
  if (!facts.business_purpose_clear && !isPublicTransport) {
    return review("The business purpose is not clear: ask the employee what was bought and why it was needed for work.");
  }

  // 4. Limits, each applied only to the line items of its own category.
  // Every check that passes is noted, to explain an approval.
  const passed: string[] = [];
  const mealTotal = totalFor(facts, "meal");
  if (mealTotal > MEAL_LIMIT) {
    if (!facts.is_client_meal) {
      return reject(`The meal costs ${eur(mealTotal)}, over the ${eur(MEAL_LIMIT)} limit.`);
    }
    if (mealTotal > CLIENT_MEAL_LIMIT) {
      return reject(`The client meal costs ${eur(mealTotal)}, over the ${eur(CLIENT_MEAL_LIMIT)} limit.`);
    }
    if (!facts.client_name?.trim()) {
      return review("The client's name is missing: check with the employee which client attended the meal.");
    }
  }
  if (mealTotal > 0) {
    const limit = facts.is_client_meal && facts.client_name?.trim() ? CLIENT_MEAL_LIMIT : MEAL_LIMIT;
    passed.push(`the meal costs ${eur(mealTotal)} (limit ${eur(limit)})`);
  }

  const accommodationTotal = totalFor(facts, "accommodation");
  if (accommodationTotal > 0) {
    if (!facts.nights) {
      return review(`The number of nights is not clear: check that the price is at most ${eur(ACCOMMODATION_LIMIT_PER_NIGHT)} per night.`);
    }
    const perNight = accommodationTotal / facts.nights;
    if (perNight > ACCOMMODATION_LIMIT_PER_NIGHT) {
      return reject(`Accommodation costs ${eur(perNight)} per night, over the ${eur(ACCOMMODATION_LIMIT_PER_NIGHT)} limit.`);
    }
    passed.push(`accommodation costs ${eur(perNight)} per night (limit ${eur(ACCOMMODATION_LIMIT_PER_NIGHT)})`);
  }

  const purchaseTotal = totalFor(facts, "equipment", "software", "services");
  if (purchaseTotal > PURCHASE_LIMIT) {
    return review(`Equipment, software and services cost ${eur(purchaseTotal)}, over the ${eur(PURCHASE_LIMIT)} limit: check that the purchase was needed and approved.`);
  }
  if (purchaseTotal > 0) {
    passed.push(`the purchase costs ${eur(purchaseTotal)} (limit ${eur(PURCHASE_LIMIT)})`);
  }

  // 5. Cases the policy does not cover.
  if (category === "transport" && !facts.is_taxi && !facts.is_public_transport) {
    return review("The policy covers only public transport and taxis: check if this type of transport can be reimbursed.");
  }
  if (category === "other") {
    return review("The policy has no rule for this type of expense: check if it can be reimbursed.");
  }

  if (isPublicTransport) passed.push("public transport is always approved");
  if (facts.is_taxi) passed.push("the taxi ride was for business");
  return approve(`Within the policy: ${passed.join(", ")}.`);
}

/** Combines the policy verdict with the AI summary into one output row. */
export function decide(claim: Claim, facts: Facts, duplicateIds: string[]): Result {
  const { decision, reason } = applyPolicy(claim, facts, duplicateIds);
  return {
    id: claim.id,
    category: mainCategory(facts),
    amountEur: cents(facts.document_total) / 100,
    decision,
    reasoning: `${facts.summary.trim().replace(/[.\s]*$/, ".")} ${reason}`,
  };
}

/** Used when the document could not be processed: a person decides instead. */
export function failedResult(claim: Claim, error: string): Result {
  return {
    id: claim.id,
    category: "other",
    amountEur: cents(claim.amountEur || 0) / 100, // taken from the claim, the document was not read
    decision: "MANUAL_REVIEW",
    reasoning: `${error}: check the category, the amount and the policy rules on the document by hand.`,
  };
}

export type DocumentIdentity = { id: string; text: string; vendor?: string; documentNumber?: string };

/**
 * Finds documents submitted more than once: same text, or same vendor and document number.
 * Returns, for each claim id, the ids of the other claims with the same document.
 */
export function findDuplicates(documents: DocumentIdentity[]): Map<string, string[]> {
  const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
  const isSame = (a: DocumentIdentity, b: DocumentIdentity): boolean => {
    if (a.text && normalize(a.text) === normalize(b.text)) return true;
    if (!a.vendor || !b.vendor || !a.documentNumber || !b.documentNumber) return false;
    return (
      normalize(a.vendor) === normalize(b.vendor) &&
      normalize(a.documentNumber) === normalize(b.documentNumber)
    );
  };
  return new Map(
    documents.map((doc) => [
      doc.id,
      documents.filter((other) => other.id !== doc.id && isSame(doc, other)).map((other) => other.id),
    ]),
  );
}
