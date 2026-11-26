// Pulls the company and role out of a job posting's page text, using Gemini structured output.

import * as z from "zod";

const Extraction = z.object({
  company: z.string().describe("The hiring company's name, e.g. 'Anduril'."),
  role: z.string().describe("The job title as posted, e.g. 'Software Engineer, New Grad'."),
});

const PROMPT = `You read the text of a job posting page and pull out two things: the hiring
company's name, and the job title exactly as posted. If either isn't clearly stated in the body,
make your best guess from the page title or URL rather than leaving it empty.`;

export async function extractJob(model, { url, title, text }) {
  const extractor = model.withStructuredOutput(Extraction, { name: "job_extraction", method: "jsonSchema" });
  const input = `URL: ${url}\nPage title: ${title}\n\n${text || ""}`;
  return extractor.invoke([
    ["system", PROMPT],
    ["human", input],
  ]);
}
