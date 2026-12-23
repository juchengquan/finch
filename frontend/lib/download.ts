// Browser helper: hand bytes the server sent to the person as a file.

export function downloadBytes(bytes: Uint8Array, filename = 'finch.sqlite3', type = 'application/x-sqlite3'): void {
  const blob = new Blob([bytes as BufferSource], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
