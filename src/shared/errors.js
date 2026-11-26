// An error that's expected and has a friendly message for the user
// (e.g. "add your Gemini key"). These are shown in the panel but not logged as bugs.
export class UserError extends Error {
  constructor(message) {
    super(message);
    this.name = "UserError";
  }
}

/** Find a UserError, even if LangChain wrapped it in another error (via `.cause`). */
export function findUserError(err) {
  for (let e = err, depth = 0; e && depth < 10; e = e.cause, depth++) {
    if (e instanceof UserError) return e;
  }
  return null;
}

/** Log only unexpected errors, so chrome://extensions → Errors stays useful. */
export function reportError(err) {
  if (!findUserError(err)) console.error(err);
}

/** Turn any error into a short message for the panel. */
export function errorMessage(err) {
  if (err?.name === "TimeoutError" || err?.name === "AbortError") {
    return "Gemini took too long to answer. Try a lighter model in Settings, or a different network.";
  }
  const userError = findUserError(err);
  return userError ? userError.message : `Something went wrong: ${err?.message ?? err}`;
}
