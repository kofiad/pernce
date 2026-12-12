// Everything the app uses from sync, loaded only through syncApp()
// (lib/syncFeature.ts) in the personal build. Importing these registers the
// background sync and push tasks, which must happen before the first render.
import "./backgroundSync";
import "./push";

export { requestSync, syncBackupSource, syncV2, timeAgo } from "./syncV2";
export { SyncRuntime } from "../components/SyncRuntime";
export { SyncScreen } from "../components/SyncScreen";
export { SyncAuthScreen } from "../components/SyncAuthScreen";
export { SyncLinkScreen } from "../components/SyncLinkScreen";
export { LinkedDevices } from "../components/LinkedDevices";
export { SyncSettingsGroup, useSyncAccountEmail, signOutBeforeWipe } from "../components/SyncSettings";
export { SyncOnboarding } from "../components/SyncOnboarding";
export { useSyncRefresh } from "../components/useSyncRefresh";
export { SyncBanner } from "../components/SyncBanner";
