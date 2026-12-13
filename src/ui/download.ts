import { zipFiles } from "../domain/zip";

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(filename: string, text: string, type: string): void {
  downloadBlob(filename, new Blob([text], { type }));
}

// The byte-order mark makes Excel read the file as UTF-8 (en dashes, accented names).
const withBom = (csv: string) => `\uFEFF${csv}`;

export function downloadCsv(filename: string, csv: string): void {
  downloadText(filename, withBom(csv), "text/csv;charset=utf-8");
}

export function downloadCsvZip(filename: string, files: readonly { name: string; csv: string }[]): void {
  const encoder = new TextEncoder();
  const bytes = zipFiles(files.map((f) => ({ name: f.name, data: encoder.encode(withBom(f.csv)) })));
  downloadBlob(filename, new Blob([bytes as BlobPart], { type: "application/zip" }));
}
