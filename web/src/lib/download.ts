/** Saves text the console already holds (a CSV export) through a transient object URL. */
export function downloadText(filename: string, content: string, mimeType: string): void {
  const href = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  // Revoking synchronously can cancel the download that click() just started in some browsers.
  setTimeout(() => URL.revokeObjectURL(href), 0);
}
