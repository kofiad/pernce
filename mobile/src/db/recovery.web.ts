// SPDX-License-Identifier: AGPL-3.0-only
import { deleteOlderCopies, savedCopies, setCopiesAside } from "./webStore";

// What the screens for a damaged or unchecked database offer
// (components/ErrorScreen.tsx). Nothing here opens a copy or needs SQLite.

/** Saves the copies the app couldn't start from as files, unchanged:
 * `<name>.db`, and any others next to it. */
export async function downloadSavedCopies(name: string): Promise<void> {
  for (const { suffix, bytes } of await savedCopies()) {
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/vnd.sqlite3" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name + suffix;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

/** Keeps the damaged copies under other keys and reloads into an empty app. */
export async function startFresh(): Promise<void> {
  await setCopiesAside();
  location.reload();
}

/** "Delete all data" covers the older copies and those set aside too. */
export { deleteOlderCopies };
