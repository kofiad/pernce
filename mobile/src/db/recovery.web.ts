import { deleteSetAside, loadSnapshot, setSnapshotAside } from "./webStore";

// What the damaged-database screen offers (components/ErrorScreen.tsx).
// Nothing here opens the damaged copy or needs SQLite.

/** Saves the damaged copy as a file, unchanged. */
export async function downloadDamagedDatabase(): Promise<void> {
  const bytes = await loadSnapshot();
  if (!bytes) return;
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/vnd.sqlite3" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "pernce-damaged.db";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Keeps the damaged copy under another key and reloads into an empty app. */
export async function startFresh(): Promise<void> {
  await setSnapshotAside();
  location.reload();
}

/** "Delete all data" covers the copies set aside too. */
export const deleteSetAsideCopies = deleteSetAside;
