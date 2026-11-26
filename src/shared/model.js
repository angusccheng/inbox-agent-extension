// The Gemini model shared by every feature.

import { ChatGoogleGenerativeAI } from "@langchain/google-genai";
import { GmailBackend } from "./gmail.js";
import { SampleBackend } from "./sample-inbox.js";

export function makeModel(settings) {
  return new ChatGoogleGenerativeAI({
    model: settings.modelName,
    // A placeholder keeps the model constructible before a key is added
    // (e.g. to show saved chats); any real request then fails with a clear error.
    apiKey: settings.geminiKey || "missing-key",
    maxRetries: 2,
  });
}

/** The inbox the features read from: the fake sample inbox, or your Gmail. */
export function makeInbox(settings) {
  return settings.useSample ? new SampleBackend() : new GmailBackend({ clientId: settings.clientId });
}
