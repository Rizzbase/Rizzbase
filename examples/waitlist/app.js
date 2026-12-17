import { createClient } from "../../sdk/browser/index.js";

// Public demo configuration. The publishable key is write only and bound
// to this demo origin. The demo passphrase seals entries in the browser;
// the server stores ciphertext and cannot read names or email addresses.
const client = createClient({
  projectId: "REPLACE_WITH_PROJECT_ID",
  publishableKey: "REPLACE_WITH_PUBLISHABLE_KEY",
  passphrase: "REPLACE_WITH_DEMO_RECORD_PASSPHRASE",
});

const form = document.querySelector("#waitlist-form");
const button = document.querySelector("#submit");
const status = document.querySelector("#status");

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  status.textContent = "Sealing your entry…";
  const data = new FormData(form);
  try {
    const record = await client.put("waitlist", null, {
      name: String(data.get("name") ?? "").trim(),
      email: String(data.get("email") ?? "").trim().toLowerCase(),
      joinedAt: new Date().toISOString(),
    });
    form.reset();
    status.textContent = `You are on the list. Record ${record.id} is sealed.`;
  } catch (error) {
    status.textContent =
      error instanceof Error ? error.message : "Your entry could not be saved.";
  } finally {
    button.disabled = false;
  }
});
