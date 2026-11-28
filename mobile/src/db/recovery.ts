// Phones keep their database in a file SQLite manages itself, so there is
// nothing here for them (recovery.web.ts is the web's).

export async function downloadSavedCopies(_name: string): Promise<void> {}

export async function startFresh(): Promise<void> {}

export async function deleteSetAsideCopies(): Promise<void> {}
