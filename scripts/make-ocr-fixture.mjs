// Builds tests/e2e/files/scanned-resume.pdf: an image-only PDF (one scanned-looking page with
// text drawn as pixels, no text layer) for the OCR browser test.
//   node scripts/make-ocr-fixture.mjs tests/e2e/files/scanned-resume.pdf
import { Jimp, loadFont } from "jimp";
import { SANS_64_BLACK } from "jimp/fonts";
import fs from "node:fs";
const [, , out] = process.argv;
const image = new Jimp({ width: 1700, height: 900, color: 0xffffffff });
const font = await loadFont(SANS_64_BLACK);
image.print({ font, x: 80, y: 120, text: "SCANNED RESUME" });
image.print({ font, x: 80, y: 300, text: "Kubernetes migration at Northwind" });
image.print({ font, x: 80, y: 480, text: "Reduced costs by forty percent" });
const jpeg = await image.getBuffer("image/jpeg", { quality: 90 });
const w = image.width, h = image.height;
const objects = [];
objects.push("<< /Type /Catalog /Pages 2 0 R >>");
objects.push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w * 0.36} ${h * 0.36}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
const content = `q ${w * 0.36} 0 0 ${h * 0.36} 0 0 cm /Im0 Do Q`;
const parts = [Buffer.from("%PDF-1.4\n")];
const offsets = [];
let length = parts[0].length;
const add = buf => { parts.push(buf); length += buf.length; };
objects.forEach((body, i) => { offsets.push(length); add(Buffer.from(`${i + 1} 0 obj\n${body}\nendobj\n`)); });
offsets.push(length);
add(Buffer.from(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`));
add(jpeg); add(Buffer.from("\nendstream\nendobj\n"));
offsets.push(length);
add(Buffer.from(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`));
const xref = length;
add(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
fs.writeFileSync(out, Buffer.concat(parts));
console.log("wrote", out, Buffer.concat(parts).length, "bytes");

// And a normal PDF with a text layer next to it (text-resume.pdf), which needs no OCR.
const lines = ["Jane Doe - Senior Engineer at Acme Corp (2020 - 2024)", "Built the billing service in Go and PostgreSQL."];
const stream = `BT /F1 14 Tf 60 740 Td ${lines.map(l => `(${l}) Tj 0 -20 Td`).join(" ")} ET`;
const textObjects = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
];
let text = "%PDF-1.4\n";
const textOffsets = textObjects.map((body, i) => { const at = text.length; text += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
const textXref = text.length;
text += `xref\n0 ${textObjects.length + 1}\n0000000000 65535 f \n${textOffsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${textObjects.length + 1} /Root 1 0 R >>\nstartxref\n${textXref}\n%%EOF\n`;
const textOut = out.replace(/scanned-resume\.pdf$/, "text-resume.pdf");
fs.writeFileSync(textOut, text);
console.log("wrote", textOut, text.length, "bytes");
