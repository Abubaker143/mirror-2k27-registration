"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { buildPdf, buildXlsx } = require("../export-utils");

test("builds a multi-page PDF with a valid cross-reference table", () => {
  const pdf = Buffer.from(buildPdf([
    Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]),
    Uint8Array.from([0xff, 0xd8, 0xff, 0xd9])
  ]));
  const pdfText = pdf.toString("latin1");
  const xrefOffset = Number(pdfText.match(/startxref\n(\d+)/)[1]);

  assert.equal(pdf.subarray(0, 8).toString("ascii"), "%PDF-1.4");
  assert.match(pdfText, /\/Count 2/);
  assert.equal(pdf.subarray(xrefOffset, xrefOffset + 4).toString("ascii"), "xref");
  assert.match(pdfText, /\/Filter \/DCTDecode/);
});

test("builds an Excel workbook with safe text cells and the requested registration columns", () => {
  const workbook = Buffer.from(buildXlsx([
    ["College name", "Spot ID", "Student name", "Event", "Mobile number", "Payment method"],
    ["College & Arts", "spot-1", "Asha <Kumar>", "Quiz", "9876543210", "Cash"],
    ["College", "spot-2", "=not a formula", "Paper Presentation", "9876543211", "GPay"]
  ], "Event registrations"));
  const archiveText = workbook.toString("utf8");

  assert.equal(workbook.readUInt32LE(0), 0x04034b50);
  assert.ok(workbook.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) !== -1);
  assert.match(archiveText, /xl\/worksheets\/sheet1\.xml/);
  assert.match(archiveText, /College name/);
  assert.match(archiveText, /spot-1/);
  assert.match(archiveText, /College &amp; Arts/);
  assert.match(archiveText, /Asha &lt;Kumar&gt;/);
  assert.match(archiveText, /t="inlineStr"><is><t xml:space="preserve">=not a formula<\/t><\/is><\/c>/);
});
