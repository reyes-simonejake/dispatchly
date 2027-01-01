import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, onSignedOut, request, sameSession, setTokens, getRefreshToken } from "./client";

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

describe("one person's requests never run or land in the next person's session (SEC-92)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    onSignedOut(null);
    setTokens(null);
  });

  /** A fetch that answers only when told to, and rejects like the real one when aborted. */
  function held() {
    const calls: Array<{ url: string; auth: string | null; signal: AbortSignal | undefined; answer: (r: Response) => void }> = [];
    vi.stubGlobal(
      "fetch",
      (url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const signal = init.signal ?? undefined;
          signal?.addEventListener("abort", () => reject(signal.reason));
          calls.push({ url, auth: new Headers(init.headers).get("authorization"), signal, answer: resolve });
        }),
    );
    return calls;
  }
  const aborted = { name: "AbortError" };

  it("aborts what is open on sign-out, and does not retry it with the next person's token", async () => {
    setTokens(pair(1));
    const calls = held();
    const waiting = request("/a");
    setTokens(null);
    setTokens(pair(2));
    await expect(waiting).rejects.toMatchObject(aborted);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.signal?.aborted).toBe(true);
  });

  it("does not deliver an answer that arrives after somebody else signed in", async () => {
    setTokens(pair(1));
    // A fetch that ignores the abort, so the answer still comes back.
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => (answer = resolve)));
    const waiting = request("/a");
    setTokens(pair(2));
    answer(json(200, { mine: "first person" }));
    await expect(waiting).rejects.toMatchObject(aborted);
  });

  it("does not retry a 401 once the person has changed, and does not sign the new person out", async () => {
    setTokens(pair(1));
    const out = vi.fn();
    onSignedOut(out);
    const urls: string[] = [];
    let answer!: (r: Response) => void;
    vi.stubGlobal("fetch", (url: string) => new Promise<Response>((resolve) => (urls.push(url), (answer = resolve))));
    const waiting = request("/a");
    setTokens(pair(2));
    answer(json(401, { code: "session_stale" }));
    await expect(waiting).rejects.toMatchObject(aborted);
    expect(urls).toHaveLength(1);
    expect(out).not.toHaveBeenCalled();
    expect(getRefreshToken()).toBe("refresh-2");
  });

  it("gives up a refresh that the next person's sign-in overtook", async () => {
    setTokens(pair(1));
    const calls = held();
    const waiting = request("/a");
    calls[0]!.answer(json(401, { code: "token_expired" }));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    setTokens(pair(2));
    await expect(waiting).rejects.toMatchObject(aborted);
    expect(calls).toHaveLength(2);
    expect(getRefreshToken()).toBe("refresh-2");
  });

  it("lets the call that revokes the old session finish", async () => {
    const calls = held();
    const logout = request("/auth/logout", { method: "POST" }, { outlivesSession: true });
    setTokens(pair(2));
    calls[0]!.answer(json(200, {}));
    await expect(logout).resolves.toEqual({});
    expect(calls[0]!.auth).toBeNull();
  });

  it("tells a job of several steps to stop, but not after the same person's tokens are refreshed", async () => {
    setTokens(pair(1));
    const same = sameSession();
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/auth/refresh")) return json(200, pair(2));
      return new Headers(init.headers).get("authorization") === "Bearer access-2" ? json(200, { ok: true }) : json(401, { code: "token_expired" });
    });
    await expect(request("/a")).resolves.toEqual({ ok: true });
    expect(same()).toBe(true);
    setTokens(null);
    expect(same()).toBe(false);
  });
});
