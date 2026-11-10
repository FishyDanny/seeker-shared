// Minimal dependency-free single-page PDF generator.
// Produces an ATS-parseable, single-column, Helvetica PDF from text lines.
// Used by the seed script so the dashboard has sample resumes to display before
// Hermes is wired up. Hermes itself produces the real tailored resumes.

const escapePdfText = (s: string): string =>
  s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");

export function buildSimplePdf(lines: string[]): Buffer {
  const margin = 72;
  const pageHeight = 792;
  const startY = pageHeight - margin;
  const leading = 16;
  const fontSize = 11;

  // Build content stream: a BT block that walks down the page line by line.
  // The first line is positioned absolutely; subsequent lines use T* (next line).
  const ops: string[] = [];
  ops.push("BT");
  ops.push(`/F1 ${fontSize} Tf`);
  ops.push(`${leading} TL`);
  ops.push(`${margin} ${startY} Td`);
  lines.forEach((line, i) => {
    const text = escapePdfText(line || " ");
    if (i === 0) {
      ops.push(`(${text}) Tj`);
    } else {
      ops.push("T*");
      ops.push(`(${text}) Tj`);
    }
  });
  ops.push("ET");
  const content = ops.join("\n") + "\n";

  // Assemble objects with byte offsets for the xref table.
  const objects: string[] = [];
  objects.push("<< /Type /Catalog /Pages 2 0 R >>");
  objects.push("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  objects.push(
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] " +
      "/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"
  );
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  objects.push(`<< /Length ${Buffer.byteLength(content, "utf8")} >>`);

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, idx) => {
    offsets[idx] = Buffer.byteLength(pdf, "utf8");
    pdf += `${idx + 1} 0 obj\n${body}\n`;
    if (idx === 4) {
      pdf += `stream\n${content}endstream\n`;
    }
    pdf += "endobj\n";
  });

  const xrefOffset = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  offsets.forEach((off) => {
    pdf += `${off.toString().padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(pdf, "utf8");
}