// SPDX-License-Identifier: AGPL-3.0-only
import { View } from "react-native";
import { Button, T } from "./ui";

/** Browsers don't scan here (docs/design W13): a web device always shows
 * its code instead, and a phone scans it. Never reached in normal use. */
export function SyncScanner({ onCancel }: { server: string | null; onCode: (text: string) => void; onCancel: () => void }) {
  return (
    <View style={{ flex: 1, padding: 24, justifyContent: "center", gap: 16 }}>
      <T variant="bodySm">This browser can’t scan codes. Show this browser’s code to your phone instead.</T>
      <Button label="Back" variant="outline" onPress={onCancel} />
    </View>
  );
}
