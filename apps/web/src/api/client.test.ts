import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, onSignedOut, request, setTokens, getRefreshToken } from "./client";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const pair = (n: number) => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}` });

describe("session refresh", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    onSignedOut(null);
    setTokens(null);
  });

  it("refreshes once for many 401s, then retries them with the new token", async () => {
    setTokens(pair(1));
    let refreshes = 0;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/auth/refresh")) {
        refreshes += 1;
        return json(200, pair(2));
      }
      return new Headers(init.headers).get("authorization") === "Bearer access-2" ? json(200, { ok: true }) : json(401, { code: "session_stale" });
    });
    await expect(Promise.all([request("/a"), request("/b"), request("/c")])).resolves.toHaveLength(3);
    expect(refreshes).toBe(1);
    expect(getRefreshToken()).toBe("refresh-2");
  });

  it("signs out when the refresh token was reused", async () => {
    setTokens(pair(1));
    const out = vi.fn();
    onSignedOut(out);
    vi.stubGlobal("fetch", async (url: string) => json(401, { code: url.includes("/auth/refresh") ? "refresh_reused" : "session_stale" }));
    await expect(request("/a")).rejects.toBeInstanceOf(ApiError);
    expect(out).toHaveBeenCalledExactlyOnceWith("reused");
    expect(getRefreshToken()).toBeNull();
  });

  it("stays signed in when the refresh fails for a passing reason", async () => {
    setTokens(pair(1));
    const out = vi.fn();
    onSignedOut(out);
    vi.stubGlobal("fetch", async (url: string) => (url.includes("/auth/refresh") ? json(429, {}, { "retry-after": "30" }) : json(401, { code: "session_stale" })));
    await expect(request("/a")).rejects.toMatchObject({ status: 429, retryAfterSec: 30 });
    expect(out).not.toHaveBeenCalled();
    expect(getRefreshToken()).toBe("refresh-1");
  });
});
