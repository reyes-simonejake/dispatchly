import { isIPv4, isIPv6 } from "node:net";

/**
 * Pure. The rate-limit key of a client address: an IPv4 address as it is, an IPv6 address reduced to its /64. One
 * subscriber normally holds a whole /64, so counting single IPv6 addresses would limit nothing (SEC-16).
 */
export function clientAddressKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const address = ip.split("%")[0]!.toLowerCase();
  const mapped = address.startsWith("::ffff:") ? address.slice(7) : address;
  if (isIPv4(mapped)) return mapped;
  if (!isIPv6(address)) return address.slice(0, 64);
  const groups = (part: string | undefined) => (part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : []);
  const [head, tail] = address.split("::");
  const left = groups(head);
  const right = groups(tail);
  const all = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${all.slice(0, 4).map((g) => Number.parseInt(g, 16).toString(16)).join(":")}::/64`;
}
