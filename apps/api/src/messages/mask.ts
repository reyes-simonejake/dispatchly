/** Pure. "mia.manager@fixture.test" -> "mi***@fixture.test". The full address is never stored in the message log. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const local = email.slice(0, at);
  return `${local.slice(0, local.length > 2 ? 2 : 1)}***${email.slice(at)}`.slice(0, 120);
}
