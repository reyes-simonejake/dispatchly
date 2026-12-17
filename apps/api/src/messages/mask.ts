/** Pure. "mia.manager@fixture.test" -> "mi***@fixture.test". The full address is never stored in the message log. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const local = email.slice(0, at);
  return `${local.slice(0, local.length > 2 ? 2 : 1)}***${email.slice(at)}`.slice(0, 120);
}

/** Pure. "0917 222 0001" -> "*** *** 0001": only the last four digits are kept. Fewer than four digits is fully hidden. */
export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.length < 4 ? "***" : `*** *** ${digits.slice(-4)}`;
}
