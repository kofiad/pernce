// SPDX-License-Identifier: AGPL-3.0-only
import { requireOptionalNativeModule } from "expo";

/** The local `pernce-icloud` module (ios/PernceICloudModule.swift): iCloud
 * upload state and device-backup exclusion, for automatic backups (#35).
 * Null where it isn't built: Android, the web, and Expo Go. */

export type UploadState = {
  state: "uploaded" | "uploading" | "waiting" | "missing" | "unavailable";
  error: "quota" | "unavailable" | "other" | null;
  message: string | null;
};

type PernceICloud = {
  uploadState(name: string): Promise<UploadState>;
  setExcludedFromBackup(uri: string, excluded: boolean): Promise<void>;
};

export default requireOptionalNativeModule<PernceICloud>("PernceICloud");
