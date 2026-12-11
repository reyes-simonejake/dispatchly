import { describe, expect, it } from "vitest";
import { clientAddressKey } from "../../src/common/client-address.js";

describe("clientAddressKey (SEC-16)", () => {
  it("keeps IPv4, unwraps IPv4-mapped IPv6", () => {
    expect(clientAddressKey("203.0.113.9")).toBe("203.0.113.9");
    expect(clientAddressKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("reduces IPv6 to its /64, however it is written", () => {
    const key = clientAddressKey("2001:db8:1:2::1");
    expect(key).toBe("2001:db8:1:2::/64");
    for (const same of ["2001:0DB8:0001:0002:ffff:ffff:ffff:ffff", "2001:db8:1:2:0:0:0:9%eth0"]) expect(clientAddressKey(same)).toBe(key);
    expect(clientAddressKey("2001:db8:1:3::1")).not.toBe(key);
    expect(clientAddressKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(clientAddressKey("::1")).toBe("0:0:0:0::/64");
  });

  it("has a key for a missing or odd address", () => {
    expect(clientAddressKey(undefined)).toBe("unknown");
    expect(clientAddressKey("x".repeat(500))).toHaveLength(64);
  });
});
