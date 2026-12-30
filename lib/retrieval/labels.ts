// How a source is introduced to the model in the prompt: the document, what kind of document it
// is, the section the passage comes from, its pages, and whether it is the whole document.
//
//   [Source 2] resume.pdf [resume] › Experience › Northwind Payments - Senior Backend Engineer (2021 - 2024), Page 1 (excerpt)
//   [Source 3] tailspin-jd.pdf [job description: what the role asks for, not the candidate's experience], Page 2 (excerpt)

const TYPE_NOTES: Record<string, string> = {
  resume: " [resume]",
  job_description: " [job description: what the role asks for, not the candidate's experience]",
  study: " [prepared by the study from the candidate's documents; only checked facts]",
};

export function sourceTitle(options: { filename: string; docType?: string; section?: string; pages?: string; completeness?: "complete" | "excerpt" }) {
  const { filename, docType, section, pages, completeness } = options;
  return `${filename}${(docType && TYPE_NOTES[docType]) ?? ""}${section ? ` › ${section}` : ""}${pages ? `, ${pages}` : ""}${
    completeness === "complete" ? " (complete document)" : completeness === "excerpt" ? " (excerpt)" : ""}`;
}
