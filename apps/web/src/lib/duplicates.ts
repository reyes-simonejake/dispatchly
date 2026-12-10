import type { Customer } from "@dispatchly/shared";

/** Last nine digits, so "+63 917 123 4567" and "0917-123-4567" are the same number. */
const phoneKey = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 9 ? digits.slice(-9) : "";
};

/** Records that share a phone number or an email with another one: id to the ids it clashes with. */
export function possibleDuplicates(customers: readonly Customer[]): Map<string, string[]> {
  const byKey = new Map<string, string[]>();
  for (const c of customers) {
    const email = c.email?.trim().toLowerCase();
    const phone = phoneKey(c.phone);
    for (const key of [phone && `p:${phone}`, email && `e:${email}`]) if (key) byKey.set(key, [...(byKey.get(key) ?? []), c.id]);
  }
  const out = new Map<string, Set<string>>();
  for (const ids of byKey.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      const others = out.get(id) ?? new Set<string>();
      for (const other of ids) if (other !== id) others.add(other);
      out.set(id, others);
    }
  }
  return new Map([...out].map(([id, set]) => [id, [...set]]));
}
