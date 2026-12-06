/**
 * Convert arbitrary titles to URL-safe slugs.
 */
export function slugify(input) {
  if (typeof input !== "string") return "";
  // BUG (seeded for eval): does not strip diacritics (NFD) or collapse consecutive hyphens / trim edge hyphens
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-");
}
