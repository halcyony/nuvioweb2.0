import { describeSignInFailure } from "./signInFailure.js";
import { AuthState } from "./authState.js";
import { clearAccountLocalData, resetAccountRuntimeState } from "./accountLocalDataReset.js";
import { SessionStore } from "../storage/sessionStore.js";
import { SUPABASE_ANON_KEY } from "../../config.js";
import { fetchSupabaseAuth } from "./supabaseAuthFetch.js";
import { decodeJwtPayload, isJwtExpired } from "./jwt.js";
import { withRequestTimeout } from "../network/withRequestTimeout.js";

const ACCOUNT_OWNER_MARKER_KEY = "nuvioAccountOwnerMarker";
const ACCOUNT_OWNER_SUBJECT_KEY = "nuvioAccountOwnerSubject";
const STARTUP_OWNER_WAIT_MS = 5000;
const SESSION_RETRY_MS = 60000;

function isTransientNetworkError(error) {
  const name = String(error?.name || "").toLowerCase();
  const message = String(error?.message || error || "").toLowerCase();
  return (
    name === "typeerror" ||
    name === "aborterror" ||
    name === "timeouterror" ||
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("load failed") ||
    message.includes("internet") ||
    message.includes("offline")
  );
}

function getStoredAccountOwnerMarker() {
  try {
    return String(globalThis.localStorage?.getItem(ACCOUNT_OWNER_MARKER_KEY) || "").trim();
  } catch (_) {
    return "";
  }
}

function createOwnerResponseError(response, message) {
  const error = new Error(message || `Unable to resolve sync owner (${response?.status || "unknown"})`);
  error.status = Number(response?.status || 0) || null;
  // The account server refuses with JSON. A hotel's or a proxy's page does not.
  try {
    const body = JSON.parse(message);
    error.fromServer = Boolean(body && typeof body === "object" && (body.code || body.message || body.error));
  } catch {
    error.fromServer = false;
  }
  return error;
}

class AuthManagerClass {
  constructor() {
    this.state = AuthState.LOADING;
    this.listeners = [];
    this.cachedEffectiveUserId = null;
    this.pendingOwnerVerification = false;
    this.refreshPromise = null;
    this.lastRefreshFailureKind = null;
    this.sessionGeneration = 0;
    this.authAttemptSequence = 0;
    this.sessionRetryTimer = null;
    this.sessionRetryListener = null;
  }

  subscribe(listener) {
    this.listeners.push(listener);
    listener(this.state);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  // A listener that throws must not stop the others from hearing the change,
  // nor abort whatever changed the state (sign-out above all).
  setState(newState, detail = {}) {
    this.state = newState;
    this.listeners.slice().forEach((listener) => {
      try {
        listener(newState, detail);
      } catch (error) {
        console.warn(`[Auth] state listener failed (${error?.name || "error"})`);
      }
    });
  }

  async bootstrap() {
    const authAttempt = this.beginAuthenticationAttempt();
    const generation = this.sessionGeneration;
    const isCurrent = () =>
      authAttempt === this.authAttemptSequence && generation === this.sessionGeneration;

    if (!SessionStore.accessToken || SessionStore.isAnonymousSession) {
      this.setState(AuthState.SIGNED_OUT);
      return;
    }

    const owner = getStoredAccountOwnerMarker();
    const subject = decodeJwtPayload(SessionStore.accessToken)?.sub;
    const resume = () => {
      if (!isCurrent() || getStoredAccountOwnerMarker() !== owner ||
          decodeJwtPayload(SessionStore.accessToken)?.sub !== subject) return false;
      return this.resumeWithCachedOwner();
    };
    // Keep the original verification alive after the startup deadline. The
    // request deadlines still release a silent connection so retry can run.
    const verification = this.verifyStartupSession(authAttempt, isCurrent, resume);
    if (!owner) return verification;
    try {
      await withRequestTimeout(() => verification, STARTUP_OWNER_WAIT_MS);
    } catch (error) {
      if (error.name !== "TimeoutError") throw error;
      resume();
    }
  }

  async verifyStartupSession(authAttempt, isCurrent, resume) {
    const refreshed = await this.refreshSessionIfNeeded();
    if (!isCurrent()) return;
    if (!refreshed) {
      if (this.lastRefreshFailureKind === "rejected") {
        await this.signOut();
      } else {
        this.scheduleSessionRetry();
        if (!resume()) this.setState(AuthState.SIGNED_OUT);
      }
      return;
    }

    try {
      await this.establishAuthenticatedSession(authAttempt, { verifyOwner: true });
      if (this.lastRefreshFailureKind === "transient") this.scheduleSessionRetry();
    } catch (error) {
      if (!isCurrent()) return;
      console.warn(`[Auth] bootstrap could not confirm the account (${error?.status || "no status"})`);
      if (error?.status === 403 && (error.fromServer || !this.isUsingCachedOwner)) {
        this.cachedEffectiveUserId = null;
        this.pendingOwnerVerification = false;
        this.setState(AuthState.SIGNED_OUT);
        return;
      }
      // An absent endpoint or a captive portal can answer without verifying
      // the session. Keep the existing data and try again.
      this.scheduleSessionRetry();
      if (!resume() && !this.isUsingCachedOwner && this.state !== AuthState.SIGNED_OUT) {
        this.setState(AuthState.SIGNED_OUT);
      }
    }
  }

  resumeWithCachedOwner() {
    const cachedOwner = getStoredAccountOwnerMarker();
    let verifiedSubject;
    try {
      verifiedSubject = globalThis.localStorage?.getItem(ACCOUNT_OWNER_SUBJECT_KEY);
    } catch (_) {
      return false;
    }
    if (!cachedOwner || !SessionStore.accessToken ||
        (verifiedSubject && decodeJwtPayload(SessionStore.accessToken)?.sub !== verifiedSubject)) return false;
    if (this.isUsingCachedOwner) return this.cachedEffectiveUserId === cachedOwner;
    this.cachedEffectiveUserId = cachedOwner;
    this.pendingOwnerVerification = true;
    this.setState(AuthState.AUTHENTICATED);
    return true;
  }

  // After a startup that could not reach the server, try again when the
  // browser comes back online or after SESSION_RETRY_MS, whichever is first.
  scheduleSessionRetry() {
    this.clearSessionRetry();
    const generation = this.sessionGeneration;
    const retry = () => {
      this.clearSessionRetry();
      if (generation === this.sessionGeneration) void this.retrySession();
    };
    this.sessionRetryTimer = setTimeout(retry, SESSION_RETRY_MS);
    this.sessionRetryTimer?.unref?.();
    if (typeof globalThis.addEventListener === "function") {
      this.sessionRetryListener = retry;
      globalThis.addEventListener("online", retry);
    }
  }

  clearSessionRetry() {
    if (this.sessionRetryTimer) clearTimeout(this.sessionRetryTimer);
    this.sessionRetryTimer = null;
    if (this.sessionRetryListener && typeof globalThis.removeEventListener === "function") {
      globalThis.removeEventListener("online", this.sessionRetryListener);
    }
    this.sessionRetryListener = null;
  }

  async retrySession() {
    if (!this.isAuthenticated || this.isUsingCachedOwner) {
      if (SessionStore.accessToken && !SessionStore.isAnonymousSession) await this.bootstrap();
      return;
    }
    const generation = this.sessionGeneration;
    const refreshed = await this.refreshSessionIfNeeded();
    if (generation !== this.sessionGeneration) return;
    if (!refreshed && this.lastRefreshFailureKind === "rejected") {
      await this.signOut();
    } else if (!refreshed || this.lastRefreshFailureKind === "transient") {
      this.scheduleSessionRetry();
    }
  }

  getAuthState() {
    return this.state;
  }

  get isAuthenticated() {
    return this.state === AuthState.AUTHENTICATED;
  }

  get isUsingCachedOwner() {
    return this.isAuthenticated && Boolean(this.cachedEffectiveUserId) && this.pendingOwnerVerification;
  }

  wasLastSessionRefreshTransientFailure() {
    return this.lastRefreshFailureKind === "transient";
  }

  isAccessTokenExpired(leewaySeconds = 30) {
    return isJwtExpired(SessionStore.accessToken, leewaySeconds);
  }

  async signInWithEmail(email, password) {
    const authAttempt = this.beginAuthenticationAttempt();
    const sessionGeneration = this.sessionGeneration;
    let writtenSession;
    try {
      await withRequestTimeout(async (signal) => {
        const checkAttempt = () => {
          if (signal.aborted) throw signal.reason;
          if (authAttempt !== this.authAttemptSequence || sessionGeneration !== this.sessionGeneration) {
            throw new Error("Session changed during sign-in");
          }
        };
        const res = await fetchSupabaseAuth("/auth/v1/token?grant_type=password", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: SUPABASE_ANON_KEY
          },
          body: JSON.stringify({ email, password }),
          signal
        });
        checkAttempt();
        if (!res.ok) throw await describeSignInFailure(res);

        const data = await res.json();
        checkAttempt();
        writtenSession = { access: data.access_token, refresh: data.refresh_token };
        SessionStore.accessToken = data.access_token;
        SessionStore.refreshToken = data.refresh_token;
        SessionStore.isAnonymousSession = false;
        await this.establishAuthenticatedSession(authAttempt, { canPublish: () => !signal.aborted, signal });
      });
    } catch (error) {
      if (writtenSession && authAttempt === this.authAttemptSequence) {
        if (error.name === "TimeoutError" && this.state === AuthState.SIGNED_OUT) {
          // The owner lookup timed out before this attempt could publish a session.
          this.authAttemptSequence += 1;
          this.refreshPromise = null;
          SessionStore.clear();
        } else {
          await this.signOut().catch(() => {});
        }
      } else if (writtenSession && SessionStore.accessToken === writtenSession.access &&
          SessionStore.refreshToken === writtenSession.refresh) {
        SessionStore.clear();
      }
      throw error;
    }
  }

  // Purely local and always completes: nothing here waits on the network.
  // The account's data is gone before anyone is told, so a listener (or the
  // screen it opens) can never see the previous account's data.
  async signOut() {
    const wasAuthenticated = this.state === AuthState.AUTHENTICATED;
    this.sessionGeneration += 1;
    this.authAttemptSequence += 1;
    this.refreshPromise = null;
    this.clearSessionRetry();
    this.cachedEffectiveUserId = null;
    this.pendingOwnerVerification = false;
    try {
      SessionStore.clear();
    } catch (_) {}
    try {
      clearAccountLocalData();
    } catch (_) {}
    // The marker exists to recognise the same account at a later startup. Once
    // signed out there is no account to recognise, and keeping it would let
    // the next sign-in fall back to this account's owner if the owner lookup
    // fails.
    try {
      globalThis.localStorage?.removeItem?.(ACCOUNT_OWNER_MARKER_KEY);
      globalThis.localStorage?.removeItem?.(ACCOUNT_OWNER_SUBJECT_KEY);
    } catch (_) {}
    this.setState(AuthState.SIGNED_OUT, { reason: "signOut", wasAuthenticated });
    try {
      await resetAccountRuntimeState();
    } catch (_) {}
  }

  getSessionGeneration() {
    return this.sessionGeneration;
  }

  beginAuthenticationAttempt() {
    // A new sign-in or startup owns the session now; a pending retry must not
    // start a competing attempt in the middle of it.
    this.clearSessionRetry();
    this.authAttemptSequence += 1;
    return this.authAttemptSequence;
  }

  isSessionCurrent(generation) {
    return this.state === AuthState.AUTHENTICATED && generation === this.sessionGeneration;
  }

  async establishAuthenticatedSession(expectedAuthAttempt = null, { canPublish = null, signal, verifyOwner = false } = {}) {
    const authAttempt = expectedAuthAttempt ?? this.authAttemptSequence;
    const checkAuthAttempt = () => {
      if (authAttempt !== this.authAttemptSequence) {
        throw new Error("Authentication attempt was superseded");
      }
      if (typeof canPublish === "function" && !canPublish()) {
        const error = new Error("Authentication publication was cancelled");
        error.code = "AUTH_PUBLICATION_CANCELLED";
        throw error;
      }
    };
    checkAuthAttempt();
    // Always resolve the owner again before profile routing. A host may replace
    // a session without an explicit sign-out, and profile index alone is not an
    // account boundary.
    if (!this.isUsingCachedOwner) this.cachedEffectiveUserId = null;
    const lookup = (signal) =>
      this.getEffectiveUserId({ assertCurrent: checkAuthAttempt, cacheResult: false, signal });
    const ownerId = verifyOwner ? await withRequestTimeout(async (signal) => {
      try {
        return await lookup(signal);
      } catch (error) {
        if (error?.code !== "STALE_OWNER_RESPONSE") throw error;
        // A concurrent token rotation supersedes the reply, so use the new
        // token within the same verification deadline.
        checkAuthAttempt();
        return lookup(signal);
      }
    }) : await lookup(signal);
    checkAuthAttempt();
    if (!ownerId) {
      throw new Error("Missing valid sync owner");
    }
    const previousOwner = getStoredAccountOwnerMarker() || null;
    const resumedOwner = this.isUsingCachedOwner ? this.cachedEffectiveUserId : null;
    this.pendingOwnerVerification = false;

    // A missing marker is treated conservatively during migration: account
    // state is cleared once, then rehydrated from the authenticated owner.
    let sessionGeneration = this.sessionGeneration;
    if (previousOwner !== ownerId || (resumedOwner && resumedOwner !== ownerId)) {
      this.sessionGeneration += 1;
      sessionGeneration = this.sessionGeneration;
      checkAuthAttempt();
      this.cachedEffectiveUserId = null;
      this.setState(AuthState.LOADING, { ownerChanged: Boolean(resumedOwner) });
      // Another tab may have signed in as this owner already. What is stored is
      // then that account's, and only this tab still holds the old one.
      clearAccountLocalData(previousOwner === ownerId ? null : undefined);
      await resetAccountRuntimeState();
      if (sessionGeneration !== this.sessionGeneration) {
        throw new Error("Authentication attempt was superseded");
      }
      checkAuthAttempt();
    }

    try {
      globalThis.localStorage?.setItem?.(ACCOUNT_OWNER_MARKER_KEY, ownerId);
      const subject = decodeJwtPayload(SessionStore.accessToken)?.sub;
      if (subject) globalThis.localStorage?.setItem?.(ACCOUNT_OWNER_SUBJECT_KEY, subject);
      else globalThis.localStorage?.removeItem?.(ACCOUNT_OWNER_SUBJECT_KEY);
    } catch (_) {}
    this.cachedEffectiveUserId = ownerId;
    if (sessionGeneration !== this.sessionGeneration) {
      throw new Error("Authentication attempt was superseded");
    }
    checkAuthAttempt();
    this.setState(AuthState.AUTHENTICATED, { ownerVerified: resumedOwner === ownerId });
  }

  async refreshSessionIfNeeded({ force = false } = {}) {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.lastRefreshFailureKind = null;
    const accessToken = SessionStore.accessToken;
    const refreshToken = SessionStore.refreshToken;
    const sessionGeneration = this.sessionGeneration;
    if (!refreshToken) {
      const usable = Boolean(accessToken) && !isJwtExpired(accessToken, 0);
      // An expired token with nothing to refresh it can never recover.
      if (!usable) this.lastRefreshFailureKind = "rejected";
      return usable;
    }

    if (!force && accessToken && !isJwtExpired(accessToken)) {
      return true;
    }

    const ownerAtStart = getStoredAccountOwnerMarker();
    const tokensUnchanged = () =>
      SessionStore.accessToken === accessToken && SessionStore.refreshToken === refreshToken;
    // Another tab or the installed app shares this session and may rotate the
    // token pair first. Its new pair is then the session: a rejection of the
    // old refresh token is expected and must not sign this device out. A pair
    // for a different account (the other tab signed in as someone else) is
    // never adopted.
    const adoptStoredTokens = () => {
      this.lastRefreshFailureKind = null;
      if (getStoredAccountOwnerMarker() !== ownerAtStart) return false;
      return Boolean(SessionStore.accessToken) && !isJwtExpired(SessionStore.accessToken, 0);
    };

    const refreshPromise = (async () => {
      try {
        const { res, data } = await withRequestTimeout(async (signal) => {
          const res = await fetchSupabaseAuth("/auth/v1/token?grant_type=refresh_token", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              apikey: SUPABASE_ANON_KEY
            },
            body: JSON.stringify({ refresh_token: refreshToken }),
            signal
          });
          return { res, data: res.ok ? await res.json() : null };
        });
        if (sessionGeneration !== this.sessionGeneration) return false;
        if (!tokensUnchanged()) return adoptStoredTokens();
        if (!res.ok) {
          this.lastRefreshFailureKind = [400, 401, 403].includes(res.status) ? "rejected" : "unavailable";
          return false;
        }
        if (!data?.access_token) {
          this.lastRefreshFailureKind = "invalid";
          return false;
        }
        SessionStore.accessToken = data.access_token;
        if (data.refresh_token) {
          SessionStore.refreshToken = data.refresh_token;
        }
        this.lastRefreshFailureKind = null;
        return true;
      } catch (error) {
        if (sessionGeneration !== this.sessionGeneration) return false;
        if (!tokensUnchanged()) return adoptStoredTokens();
        console.warn("Session refresh failed", error);
        if (isTransientNetworkError(error) && accessToken) {
          this.lastRefreshFailureKind = "transient";
          return true;
        }
        this.lastRefreshFailureKind = "failed";
        return false;
      } finally {
        if (this.refreshPromise === refreshPromise) this.refreshPromise = null;
      }
    })();
    this.refreshPromise = refreshPromise;

    return refreshPromise;
  }

  async getEffectiveUserId({ assertCurrent = () => {}, cacheResult = true, signal } = {}) {
    const sessionGeneration = this.sessionGeneration;
    const checkCurrent = () => {
      if (signal?.aborted) throw signal.reason;
      assertCurrent();
      if (sessionGeneration !== this.sessionGeneration) {
        throw new Error("Session changed while resolving sync owner");
      }
    };
    checkCurrent();
    if (cacheResult && this.cachedEffectiveUserId) return this.cachedEffectiveUserId;

    if (!SessionStore.accessToken) {
      const refreshed = await this.refreshSessionIfNeeded();
      checkCurrent();
      if (!refreshed || !SessionStore.accessToken) {
        await this.signOut();
        throw new Error("Missing valid session token");
      }
    }
    let requestToken = SessionStore.accessToken;
    const authHeaders = {
      "Content-Type": "application/json",
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${requestToken}`
    };
    let res = await fetchSupabaseAuth("/rest/v1/rpc/get_sync_owner", {
      method: "POST", headers: authHeaders, signal
    });
    const checkRequestToken = () => {
      checkCurrent();
      if (requestToken !== SessionStore.accessToken) {
        const error = new Error("Session token changed while resolving sync owner");
        error.code = "STALE_OWNER_RESPONSE";
        throw error;
      }
    };
    checkRequestToken();
    if (res.status === 401) {
      const refreshed = await this.refreshSessionIfNeeded();
      checkCurrent();
      if (refreshed) {
        requestToken = SessionStore.accessToken;
        res = await fetchSupabaseAuth("/rest/v1/rpc/get_sync_owner", {
          method: "POST",
          headers: { ...authHeaders, Authorization: `Bearer ${requestToken}` }, signal
        });
        checkRequestToken();
      }
    }
    if (!res.ok) {
      const responseText = await res.text();
      checkRequestToken();
      if (res.status === 401) await this.signOut();
      throw createOwnerResponseError(res, responseText);
    }
    const data = await res.json();
    checkRequestToken();
    const id = typeof data === "string" ? data.trim() : "";
    if (!id) throw new Error("Invalid sync owner response");
    if (cacheResult) this.cachedEffectiveUserId = id;
    return id;
  }
}

export const AuthManager = new AuthManagerClass();
