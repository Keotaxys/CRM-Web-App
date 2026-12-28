export const NO_CATEGORY = 'ຍັງບໍ່ຈັດໝວດໝູ່';
export const DEFAULT_CATEGORIES = ['ຕະຫຼາດຫຼັກ 3', 'ຕະຫຼາດຫຼັກ 2', 'ນັກຮຽນ ມ.ປາຍ'];

// Keep option IDs free of whitespace and separate actual names from filter actions.
export function categoryKey(name) {
  return name ? 'name:' + encodeURIComponent(name.toLowerCase()) : '';
}

export function categoryOptions(names) {
  const options = new Map();
  for (const label of [...DEFAULT_CATEGORIES, ...names]) {
    if (typeof label !== 'string' || !label.trim()) continue;
    const key = categoryKey(label);
    if (!options.has(key)) options.set(key, { label, value: key });
  }
  return [...options.values()];
}

export function filterCustomers(customers, filters) {
  const term = filters.search.trim().toLowerCase();
  return customers.filter((customer) => {
    const category = categoryKey(customer.category) || 'none';
    return (!filters.category || category === filters.category)
      && (filters.status === 'ທັງໝົດ' || customer.status === filters.status)
      && (filters.priority === 'ທັງໝົດ' || customer.priority === filters.priority)
      && (!term || [customer.name, customer.phone, customer.address, customer.note, customer.category]
        .some((value) => typeof value === 'string' && value.toLowerCase().includes(term)));
  });
}
