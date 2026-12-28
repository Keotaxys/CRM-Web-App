// Shared by the web client and the sync function. Keep this module free of SDK imports.
export const CATEGORY_LIMIT = 80;

export function normalizeCategory(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || /[\p{Cc}\u2028\u2029]/u.test(value)) {
    throw new TypeError('Invalid category name');
  }
  const name = value.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if ([...name].length > CATEGORY_LIMIT) throw new RangeError('Category name too long');
  return name || null;
}

// Escape percent first, so literal "%2F" and "/" are distinct document IDs.
export function categoryPath(branchId, name) {
  if (!/^\d{3}$/.test(branchId)) throw new TypeError('Invalid category branch');
  const key = name.toLowerCase().replaceAll('%', '%25').replaceAll('/', '%2F');
  return 'customerCategories/' + branchId + '/names/c-' + key;
}
