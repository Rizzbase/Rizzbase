import { initWebsiteSentry } from "./sentry";

try {
  initWebsiteSentry();
} catch {
  // Telemetry must never block or blank the app.
}
