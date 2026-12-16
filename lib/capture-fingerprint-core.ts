// Titration MCP — the capture fingerprint (PURE, import-free, offline-tested).
//
// THE GAP THIS CLOSES: a verdict compares two captures and attributes the difference to
// the change under test. That only holds if everything else stayed the same. A capture
// script edited between the two runs, a dependency bump, a different model behind the
// system — each moves the rate, and the verdict reads exactly like a real result.
//
// The engine never clones or runs the Player's code, so it cannot see the rig. The Player
// declares it instead: an open {name: value} map of what must be IDENTICAL on both sides
// (capture-script hash, corpus hash, lockfile hash, the model the system calls). The
// engine does not interpret the entries. It freezes the map with the baseline and says
// when a later capture declares something different. The change under test does not
// belong in the map — it is the one thing meant to differ.

export const FINGERPRINT_LIMITS = { entries: 32, key: 64, value: 256 } as const;

/** Returns undefined when absent; throws, naming `label`, when present and malformed. */
export function normalizeFingerprint(value: unknown, label: string): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object map of {name: string}`);
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return undefined;
  if (entries.length > FINGERPRINT_LIMITS.entries) {
    throw new Error(`${label} has ${entries.length} entries; maximum is ${FINGERPRINT_LIMITS.entries}`);
  }
  const out: Record<string, string> = {};
  for (const [key, entry] of entries) {
    if (!key.trim() || key.length > FINGERPRINT_LIMITS.key) {
      throw new Error(`${label} key '${key.slice(0, FINGERPRINT_LIMITS.key)}' must be 1 to ${FINGERPRINT_LIMITS.key} characters`);
    }
    if (typeof entry !== "string" || entry.length > FINGERPRINT_LIMITS.value) {
      throw new Error(`${label}['${key}'] must be a string of at most ${FINGERPRINT_LIMITS.value} characters`);
    }
    out[key] = entry;
  }
  return out;
}

export interface FingerprintDrift {
  changed: string[]; // declared on both sides with different values
  missing: string[]; // frozen with the baseline, not declared on the candidate
  added: string[]; // declared on the candidate only (reported; nothing to compare against)
  drifted: boolean; // changed or missing is non-empty
}

// Only what the BASELINE froze is binding: a name it declared must come back with the
// same value. A name the candidate adds has no frozen value to disagree with.
export function compareFingerprints(
  baseline: Record<string, string>,
  candidate: Record<string, string>,
): FingerprintDrift {
  const changed: string[] = [];
  const missing: string[] = [];
  for (const key of Object.keys(baseline).sort()) {
    if (!(key in candidate)) missing.push(key);
    else if (candidate[key] !== baseline[key]) changed.push(key);
  }
  const added = Object.keys(candidate).filter((key) => !(key in baseline)).sort();
  return { changed, missing, added, drifted: changed.length > 0 || missing.length > 0 };
}
