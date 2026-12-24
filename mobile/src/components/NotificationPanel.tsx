// SPDX-License-Identifier: AGPL-3.0-only
import { router, usePathname } from "expo-router";
import { useEffect, useRef, type ComponentRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { snoozeBackupReminder } from "../data/backupReminder";
import { notifyChange } from "../data/changes";
import { cloudBackupsOn } from "../data/cloudBackup";
import { db } from "../db/client";
import { cloudBackupsSupported } from "../lib/cloudBackups";
import { cloudProvider } from "../lib/cloudProvider";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { RAIL_WIDTH, SIDE_WIDTH, useLayout } from "../lib/layout";
import { setNotificationPanel, useNotificationPanel, useNotifications, useNotSaving, type AppNotification } from "../lib/notifications";
import { radius, useTheme } from "../lib/theme";
import { ChoiceSheet, SheetSurface } from "./inputs";
import { BackupSavedPrompt, useBackupExport } from "./BackupSaved";
import { BELL_ID } from "./NotificationBell";
import { sectionOf } from "./SideNav";
import { Button, Card, IconButton, T } from "./ui";

const close = () => setNotificationPanel("closed");

/** How often a panel waiting to open by itself looks for its moment. */
const WAIT_MS = 500;

/** Web: whether opening now would interrupt: a text field has focus, or a
 * dialog or sheet is open. */
function busy() {
  const el = document.activeElement;
  return (
    (el instanceof HTMLElement && (el.matches("input, textarea, select") || el.isContentEditable)) ||
    document.querySelector('[aria-modal="true"]') !== null
  );
}

/** Opens the panel by itself once each time a problem starts (web only:
 * phones have none yet), when it won't interrupt a form or typing. */
function useAutoOpen(problem: boolean) {
  const path = usePathname();
  const onForm = sectionOf(path) === null && !/^\/(accounts|budgets)\//.test(path);
  const shown = useRef(false);
  useEffect(() => {
    if (!problem) shown.current = false;
    if (Platform.OS !== "web" || !problem || shown.current || onForm) return;
    const open = () => {
      if (busy()) return false;
      shown.current = true;
      setNotificationPanel("auto");
      return true;
    };
    if (open()) return;
    const timer = setInterval(() => {
      if (open()) clearInterval(timer);
    }, WAIT_MS);
    return () => clearInterval(timer);
  }, [problem, onForm]);
}

/** One inset card (M05d, M05f): both kinds offer a backup. */
function Notification({ kind }: AppNotification) {
  const reminder = kind === "backup_due";
  const { c } = useTheme();
  const t = useT();
  const { exporting, asking, start, answer } = useBackupExport();
  // Where automatic cloud backups exist, the reminder offers them
  // rather than a file (pernce_design.md, notification-panel).
  const backupsOn = useData(cloudBackupsOn);
  const offerCloud = reminder && cloudBackupsSupported && !backupsOn;
  return (
    <Card inset style={s.item}>
      <View style={s.itemRow}>
        <View style={[s.itemPlate, { backgroundColor: c.card }]}>
          <IconButton icon={reminder ? "file" : "alert"} size="sm" variant="ghost" iconColor={c.warning} label="" />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <T variant="label">{reminder ? t.notifications.backupDue : t.notifications.notSaving}</T>
          <T variant="caption" color={c.mute}>
            {reminder ? (offerCloud ? t.notifications.backupDueCloudBody(cloudProvider === "icloud" ? t.backups.iCloudDrive : t.backups.googleDrive) : t.notifications.backupDueBody) : t.notifications.notSavingBody}
          </T>
        </View>
      </View>
      {asking ? (
        <BackupSavedPrompt onAnswer={answer} />
      ) : (
        <View style={s.actions}>
          {offerCloud ? (
            <Button
              label={t.backups.turnOn}
              icon="cloud"
              small
              onPress={() => {
                close();
                router.push("/backups");
              }}
            />
          ) : (
            <Button label={t.data.exportBackup} icon="upload" small loading={exporting} onPress={start} />
          )}
          {reminder ? (
            <Button
              label={t.onboarding.notNow}
              variant="text"
              small
              onPress={() => {
                snoozeBackupReminder(db);
                notifyChange();
              }}
            />
          ) : null}
        </View>
      )}
    </Card>
  );
}

function Contents() {
  const { c } = useTheme();
  const t = useT();
  const items = useNotifications();
  if (items.length > 0) return items.map((n) => <Notification key={n.kind} kind={n.kind} />);
  return (
    <View style={s.empty}>
      <IconButton icon="bell" label="" />
      <T variant="label" align="center" style={{ marginTop: 8 }}>
        {t.notifications.empty}
      </T>
      <T variant="caption" color={c.mute} align="center">
        {t.notifications.emptyBody}
      </T>
    </View>
  );
}

/** notification-panel, opened by the bell or, when a problem starts, by
 * itself. From 768px it's a popover beside the bell (W01b, W01c), and below
 * that a sheet (M05d, M05e). Mounted once, over the whole app.
 *
 * react-native-web's Modal takes focus as soon as it opens. So the popover
 * isn't a Modal, and neither is the sheet when it opens by itself. */
export function NotificationPanel() {
  const { c } = useTheme();
  const t = useT();
  const { nav, wide } = useLayout();
  const state = useNotificationPanel();
  const problem = useNotSaving();
  useAutoOpen(problem);

  const popover = useRef<ComponentRef<typeof View>>(null);
  const inPage = Platform.OS === "web" && state !== "closed" && (wide || state === "auto");

  // What Modal would do: Esc or a press outside closes it, and focus moves
  // in (only if the owner opened it) and goes back afterwards.
  useEffect(() => {
    if (!inPage) return;
    const el = popover.current as unknown as HTMLElement | null;
    const before = document.activeElement;
    if (state === "open") el?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[aria-modal="true"]')) close();
    };
    const onPress = (e: PointerEvent) => {
      const target = e.target as Element;
      if (!el?.contains(target) && !target.closest(`[data-testid="${BELL_ID}"]`)) close();
    };
    document.addEventListener("keyup", onKey);
    document.addEventListener("pointerdown", onPress, true);
    return () => {
      document.removeEventListener("keyup", onKey);
      document.removeEventListener("pointerdown", onPress, true);
      const active = document.activeElement;
      const inside = el?.contains(active) || active === document.body || active === null;
      if (inside && before instanceof HTMLElement && before !== document.body) before.focus();
    };
  }, [inPage, state]);

  const announce = (
    <View role="alert" style={s.announce}>
      <T variant="caption">{problem ? `${t.notifications.notSaving}. ${t.notifications.notSavingBody}` : ""}</T>
    </View>
  );

  return (
    <>
      {Platform.OS === "web" ? announce : null}
      {inPage && wide ? (
        <View
          ref={popover}
          role="dialog"
          aria-label={t.notifications.title}
          tabIndex={-1}
          style={[
            s.popover,
            { left: (nav === "rail" ? RAIL_WIDTH : SIDE_WIDTH) + 12, backgroundColor: c.sheet, borderColor: c.hairline },
          ]}
        >
          <T variant="heading" style={{ marginBottom: 16 }}>
            {t.notifications.title}
          </T>
          <Contents />
        </View>
      ) : null}
      {inPage && !wide ? (
        <View style={[StyleSheet.absoluteFill, s.over]}>
          <SheetSurface title={t.notifications.title} onClose={close} surfaceRef={popover}>
            <Contents />
          </SheetSurface>
        </View>
      ) : null}
      {wide ? null : (
        <ChoiceSheet visible={state === "open"} title={t.notifications.title} onClose={close}>
          <Contents />
        </ChoiceSheet>
      )}
    </>
  );
}

const s = StyleSheet.create({
  over: { zIndex: 10 },
  popover: { position: "absolute", bottom: 24, width: 360, zIndex: 10, borderWidth: 1, borderRadius: radius.lg, padding: 20 },
  item: { padding: 16, gap: 16 },
  itemRow: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  itemPlate: { borderRadius: radius.full },
  empty: { alignItems: "center", gap: 8, paddingTop: 24, paddingHorizontal: 16, paddingBottom: 16 },
  // Read out when it changes, never seen.
  announce: { position: "absolute", width: 1, height: 1, overflow: "hidden", opacity: 0 },
});
