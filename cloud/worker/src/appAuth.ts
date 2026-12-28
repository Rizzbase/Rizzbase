// App user auth and rule presets for Rizzbase Cloud projects.
//
// Developer account auth answers who owns the project. App user auth
// answers who uses the developer product. Records stay sealed, so rules
// govern actor, action and record ownership only. Content rules belong
// in the SDK where plain records exist.

export type RulePreset =
  | "private"
  | "public_write_private_read"
  | "shared_workspace"
  | "admin_only";

export type RuleActor = "publishable" | "app_user" | "secret" | "dashboard";
export type RuleAction = "create" | "read" | "update" | "delete";

export const RULE_PRESETS: Array<{
  id: RulePreset;
  label: string;
  description: string;
}> = [
  {
    id: "private",
    label: "Private app",
    description:
      "Signed in app users create, read, update and delete only records they own. Publishable keys cannot write alone.",
  },
  {
    id: "public_write_private_read",
    label: "Public write, private read",
    description:
      "A publishable key can create sealed records such as waitlist entries. Signed in app users reach only records they own.",
  },
  {
    id: "shared_workspace",
    label: "Shared workspace",
    description:
      "Signed in app users can read and write shared project records. Delete stays with the record owner, a secret key or the dashboard.",
  },
  {
    id: "admin_only",
    label: "Admin only",
    description:
      "App users and publishable keys cannot touch records. A secret key or the dashboard manages every record.",
  },
];

export const DEFAULT_RULE_PRESET: RulePreset = "public_write_private_read";

export function cleanRulePreset(value: unknown): RulePreset | null {
  return RULE_PRESETS.some((preset) => preset.id === value)
    ? (value as RulePreset)
    : null;
}

export function cleanRuleActor(value: unknown): RuleActor | null {
  return value === "publishable" ||
    value === "app_user" ||
    value === "secret" ||
    value === "dashboard"
    ? value
    : null;
}

export function cleanRuleAction(value: unknown): RuleAction | null {
  return value === "create" ||
    value === "read" ||
    value === "update" ||
    value === "delete"
    ? value
    : null;
}

export interface RuleDecision {
  allowed: boolean;
  reason: string;
}

export function decideRule(input: {
  preset: RulePreset;
  actor: RuleActor;
  action: RuleAction;
  ownsRecord?: boolean;
}): RuleDecision {
  const { preset, actor, action, ownsRecord = false } = input;
  if (actor === "secret" || actor === "dashboard") {
    return {
      allowed: true,
      reason:
        actor === "secret"
          ? "A secret key acts for the developer server inside its one project."
          : "The dashboard acts for a project member with the matching project role.",
    };
  }
  if (preset === "admin_only") {
    return {
      allowed: false,
      reason: "Admin only projects refuse app user and publishable record access.",
    };
  }
  if (actor === "publishable") {
    if (preset === "public_write_private_read" && action === "create") {
      return {
        allowed: true,
        reason:
          "Public write allows a publishable key to create one sealed record from an allowed origin.",
      };
    }
    return {
      allowed: false,
      reason:
        "Publishable keys can create sealed records only when the public write preset is active.",
    };
  }
  if (preset === "shared_workspace") {
    if (action === "delete" && !ownsRecord) {
      return {
        allowed: false,
        reason:
          "Shared workspace delete stays with the record owner, a secret key or the dashboard.",
      };
    }
    return {
      allowed: true,
      reason: "Shared workspace app users can work with shared sealed records.",
    };
  }
  if (action === "create") {
    return {
      allowed: true,
      reason: "A signed in app user can create a sealed record they own.",
    };
  }
  if (ownsRecord) {
    return {
      allowed: true,
      reason: "The signed in app user owns this sealed record.",
    };
  }
  return {
    allowed: false,
    reason: "Private records stay with the app user who owns them.",
  };
}

export function cleanAppEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254) return null;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export function cleanAppPassword(value: unknown): string | null {
  return typeof value === "string" &&
    value.length >= 10 &&
    value.length <= 128
    ? value
    : null;
}

export function cleanExternalId(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const externalId = String(value).trim();
  return externalId.length > 0 && externalId.length <= 160
    ? externalId
    : null;
}

export function cleanMigrationSource(value: unknown): string | null {
  return value === "supabase" || value === "firebase" || value === "generic"
    ? value
    : null;
}

// --- Owner visible app user fields ---------------------------------------
// The dashboard shows who uses the developer product. It never shows
// passwords, hashes, session tokens, reset tokens or provider subjects.

export type AppUserRole = "user" | "admin" | "moderator" | "support";
export const APP_USER_ROLES: AppUserRole[] = [
  "user",
  "admin",
  "moderator",
  "support",
];

export function cleanAppUserRole(value: unknown): AppUserRole | null {
  return APP_USER_ROLES.includes(value as AppUserRole)
    ? (value as AppUserRole)
    : null;
}

export function cleanDisplayName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (name.length === 0) return null;
  return name.length <= 120 ? name : null;
}

// One plain provider label for the dashboard. External identity wins,
// then import source, then anonymous, then email and password.
export function appUserProvider(row: {
  auth_provider?: string | null;
  source?: string | null;
  is_anonymous?: number | boolean | null;
}): string {
  if (row.auth_provider) return row.auth_provider;
  if (row.source) return row.source;
  if (row.is_anonymous) return "anonymous";
  return "email";
}

export function cleanAppUserStatusFilter(
  value: string | null
): "active" | "disabled" | "invited" | null {
  return value === "active" || value === "disabled" || value === "invited"
    ? value
    : null;
}

export function cleanProviderFilter(value: string | null): string | null {
  if (!value) return null;
  const provider = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(provider) ? provider : null;
}

// CSV cell with spreadsheet formula guard. Export holds safe fields
// only, and a leading formula character is neutralised before quoting.
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
