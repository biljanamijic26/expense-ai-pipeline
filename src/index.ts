async function main(): Promise<void> {
  console.log("Expense AI pipeline: not implemented yet.");
}

// Last safety net: the program reports the problem instead of crashing.
main().catch((error) => {
  console.error("Unexpected error:", error);
  process.exitCode = 1;
});
