// Why a sign-in did not work, in words the person can act on. Everything used to
// read "check your email and password", also a server that did not answer.

/** Error for a refused sign-in; keeps the server's status and code, never its text. */
export async function describeSignInFailure(response) {
  const error = new Error("Login failed");
  error.status = Number(response?.status || 0);
  try {
    const body = await response.json();
    const code = String(body?.error_code || body?.error || body?.code || "");
    if (/^[a-z0-9_]{1,40}$/i.test(code)) error.code = code.toLowerCase();
    if (!error.code && /email not confirmed/i.test(String(body?.msg || body?.error_description || ""))) error.code = "email_not_confirmed";
  } catch {
    // No readable answer: the status says enough.
  }
  return error;
}

/** Text key, fallback and the detail to show for an error of signInWithEmail. */
export function signInFailureText(error, { online = true } = {}) {
  const status = Number(error?.status || 0);
  const code = String(error?.code || "");
  const detail = [status || "", code].filter(Boolean).join(" ");
  if (error?.name === "TimeoutError") return { key: "account_error_signin_timeout", fallback: "Sign-in timed out. Try again.", detail: "" };
  if (!online) return { key: "account_error_no_internet", fallback: "No internet connection.", detail: "" };
  if (code === "email_not_confirmed") return { key: "account_error_email_not_confirmed", fallback: "Please confirm your email first.", detail: "" };
  if (status === 429 || /rate_limit/.test(code)) return { key: "account_error_rate_limited", fallback: "Too many attempts. Please try again later.", detail };
  if (["invalid_credentials", "invalid_grant"].includes(code)) return { key: "account_error_invalid_credentials", fallback: "Incorrect email or password.", detail: "" };
  if (status >= 500) return { key: "account_error_service_unavailable", fallback: "Service unavailable. Please try again later.", detail };
  if (!status) return { key: "account_error_connection_refused", fallback: "Could not connect to server.", detail: String(error?.name || "") };
  return { key: "account_error_generic_retry", fallback: "Something went wrong. Please try again.", detail };
}
