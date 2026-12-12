// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { Share, StyleSheet, Text, View } from "react-native";
import { useT } from "../lib/i18n";
import { FONT, radius, useTheme } from "../lib/theme";
import { Actions, Button, Card, IconButton, InsetNote, T } from "./ui";

/** M30: the recovery key, shown once (sync and encrypted backups, M25d).
 * Continue stays secondary until the key is saved or copied. */
export function RecoveryKeyView({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const [saved, setSaved] = useState(false);
  const groups = recoveryKey.split("-");
  const rows = Array.from({ length: Math.ceil(groups.length / 3) }, (_, i) => groups.slice(i * 3, i * 3 + 3));
  return (
    <>
      <View style={{ marginTop: 8, marginBottom: 20 }}>
        <IconButton icon="key" label={t.recoveryKey.title} px={64} iconVariant="l" />
      </View>
      <T variant="title" style={{ marginBottom: 8 }}>
        {t.recoveryKey.title}
      </T>
      <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
        {t.recoveryKey.body}
      </T>
      <Card style={{ marginBottom: 16 }}>
        <View style={s.rkey} accessible accessibilityLabel={`${t.recoveryKey.title}: ${recoveryKey}`}>
          {rows.map((row, r) => (
            <View key={r} style={s.rkeyRow}>
              {[0, 1, 2].map((i) => (
                <View key={i} style={[s.rkeyCell, row[i] ? { backgroundColor: c.inset } : null]}>
                  <Text style={[s.rkeyText, { color: c.text }]}>{row[i] ?? ""}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </Card>
      <InsetNote icon="alert">{t.recoveryKey.keepSafe}</InsetNote>
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label={t.recoveryKey.save}
          variant={saved ? "outline" : "primary"}
          icon="copy"
          onPress={() =>
            Share.share({ message: t.recoveryKey.shared(recoveryKey) })
              .then((r) => r.action === Share.sharedAction && setSaved(true))
              .catch(() => {})
          }
        />
        <Button label={t.recoveryKey.continue} variant={saved ? "primary" : "outline"} onPress={onDone} />
      </Actions>
    </>
  );
}

const s = StyleSheet.create({
  rkey: { gap: 8 },
  rkeyRow: { flexDirection: "row", gap: 8 },
  rkeyCell: { flex: 1, borderRadius: radius.sm, paddingVertical: 12, alignItems: "center" },
  rkeyText: { fontFamily: FONT.mono, fontSize: 15, lineHeight: 20, letterSpacing: 0.5 },
});
