import { randomUUID } from "node:crypto";
import { openExampleProject, promptSession, recordError } from "./common.mjs";

// Offline expense tracker. Amounts are stored as integer minor units
// (for example kobo or cents) so totals never drift through float rounding.
const input = promptSession();

try {
  const { db, collection } = await openExampleProject("expenses.rizz", "Expenses", "expenses");
  console.log(`Expenses are stored in the encrypted Project at ${db.path}`);

  while (true) {
    const action = (await input.question("\n[a]dd expense  [l]ist  [t]otal  [q]uit > ")).trim().toLowerCase();
    if (action === "q") break;

    if (action === "a") {
      const label = (await input.question("Label: ")).trim();
      const amountText = (await input.question("Amount in minor units: ")).trim();
      const amountMinor = Number(amountText);
      if (!label || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
        console.log("A label and a positive whole amount in minor units are required.");
        continue;
      }
      const id = `expense-${Date.now()}-${randomUUID().slice(0, 8)}`;
      await db.createDocument(collection.id, id, {
        label,
        amountMinor,
        createdAt: new Date().toISOString(),
      });
      console.log(`Saved expense ${id}.`);
      continue;
    }

    if (action === "l" || action === "t") {
      const expenses = await db.queryCollection(collection.id)
        .orderBy("createdAt", "desc")
        .exec();
      if (action === "l") {
        if (!expenses.length) console.log("No expenses yet.");
        for (const expense of expenses) {
          console.log(`${expense.data.createdAt}  ${expense.data.amountMinor}  ${expense.data.label}`);
        }
      } else {
        const totalMinor = expenses.reduce((sum, expense) => sum + expense.data.amountMinor, 0);
        console.log(`Total minor units: ${totalMinor}`);
      }
      continue;
    }

    console.log("Choose a, l, t, or q.");
  }
} catch (error) {
  recordError(error);
} finally {
  input.close();
}
