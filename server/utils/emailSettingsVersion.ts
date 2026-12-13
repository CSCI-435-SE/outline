import { createHash } from "node:crypto";

/**
 * Computes a version for the stored email settings. It changes whenever a
 * setting is added, changed or removed, so a client can tell that the settings
 * it last read are out of date.
 *
 * @param settings the stored settings, in any order.
 * @returns a short version string.
 */
export function emailSettingsVersion(
  settings: { key: string; updatedAt: Date }[]
) {
  const material = [...settings]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((setting) => `${setting.key}:${setting.updatedAt.getTime()}`)
    .join("|");
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}
