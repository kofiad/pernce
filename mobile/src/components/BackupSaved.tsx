// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { translateError } from "../i18n";
import { showAlert } from "../lib/alert";
import { confirmBackupSaved, shareBackup, type SharedBackup } from "../lib/backupFile";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { Button, T } from "./ui";

/** Exporting the JSON backup, and on phones asking afterwards whether the
 * file was kept (pernce_design.md, notification-panel; artboard M05k, M25c).
 * `asking` is the shared backup waiting for an answer. */
export function useBackupExport() {
  const t = useT();
  const [exporting, setExporting] = useState(false);
  const [asking, setAsking] = useState<SharedBackup | null>(null);

  async function start() {
    setExporting(true);
    try {
      setAsking(await shareBackup());
    } catch (e) {
      showAlert(t.common.somethingWentWrong, translateError(e, t));
    } finally {
      setExporting(false);
    }
  }

  function answer(saved: boolean) {
    if (saved && asking) confirmBackupSaved(asking);
    setAsking(null);
  }

  return { exporting, asking, start, answer };
}

/** "Did you save the file?", in place of the card's export button. */
export function BackupSavedPrompt({ onAnswer }: { onAnswer: (saved: boolean) => void }) {
  const { c } = useTheme();
  const t = useT();
  return (
    <View>
      <T variant="label">{t.data.savedQuestion}</T>
      <T variant="caption" color={c.mute} style={{ marginTop: 4 }}>
        {t.data.savedBody}
      </T>
      <View style={s.actions}>
        <Button label={t.data.savedYes} small onPress={() => onAnswer(true)} />
        <Button label={t.data.savedNo} variant="text" small onPress={() => onAnswer(false)} />
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 12 },
});
