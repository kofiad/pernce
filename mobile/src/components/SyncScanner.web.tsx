// SPDX-License-Identifier: AGPL-3.0-only
import { View } from "react-native";
import { useT } from "../lib/i18n";
import { Button, T } from "./ui";

/** Browsers don't scan here (docs/design W13): a web device always shows
 * its code instead, and a phone scans it. Never reached in normal use. */
export function SyncScanner({ onCancel }: { server: string | null; onCode: (text: string) => void; onCancel: () => void }) {
  const t = useT();
  return (
    <View style={{ flex: 1, padding: 24, justifyContent: "center", gap: 16 }}>
      <T variant="bodySm">{t.sync.link.browserCantScan}</T>
      <Button label={t.common.back} variant="outline" onPress={onCancel} />
    </View>
  );
}
