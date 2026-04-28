import fs from "node:fs";
import path from "node:path";

import { parseDocumentUpload } from "../src/lib/parser.mjs";

const fixtureDir = process.argv[2];

if (!fixtureDir) {
  throw new Error("Missing fixture directory argument");
}

const docx = fs.readFileSync(path.join(fixtureDir, "sample.docx")).toString("base64");
const pdf = fs.readFileSync(path.join(fixtureDir, "sample.pdf")).toString("base64");

const docxResult = await parseDocumentUpload({
  filename: "sample.docx",
  base64Data: docx,
});

const pdfResult = await parseDocumentUpload({
  filename: "sample.pdf",
  base64Data: pdf,
});

console.log(
  JSON.stringify(
    {
      docxText: docxResult.text,
      pdfText: pdfResult.text,
      pdfPages: pdfResult.metadata.pages,
    },
    null,
    2,
  ),
);
