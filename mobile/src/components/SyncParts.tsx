import { useRef, useState, type ReactNode } from "react";
import { Pressable, Share, StyleSheet, Text, TextInput, View, type TextInputInstance } from "react-native";
import { FONT, radius, useTheme } from "../lib/theme";
import { SyncV2Error } from "../sync/v2/api";
import { Actions, Button, Card, IconButton, InsetNote, T } from "./ui";

/** Pieces the sync v2 screens share (docs/design M26–M38): the intro
 * block, the 6-digit code boxes, the recovery key, matching codes, and how
 * errors read. English only, like the other sync screens. */

export function syncMessage(e: unknown): string {
  if (e instanceof SyncV2Error) {
    if (e.code === "network") return e.message;
    if (e.code === "invalid_code") return "That code is wrong or has expired. Request a new one.";
    if (e.code === "email_unavailable") return "The server can't send email right now. Try again later.";
    if (e.code === "link_expired") return "That link code expired. Start again.";
    if (e.code === "link_taken") return "That code was already used. Start again.";
    if (e.code === "rate_limited") return "Too many attempts. Wait a few minutes and try again.";
  }
  return e instanceof Error ? e.message : String(e);
}

/** A screen's intro: optional 64px icon plate, heading, muted lead. */
export function Intro({ icon, title, children, top = 8, iconColor }: { icon?: string; title: string; children?: ReactNode; top?: number; iconColor?: string }) {
  const { c } = useTheme();
  return (
    <>
      {icon ? (
        <View style={{ marginTop: top, marginBottom: 20 }}>
          <IconButton icon={icon} label={title} px={64} iconVariant="l" iconColor={iconColor} />
        </View>
      ) : null}
      <T variant="title" style={{ marginTop: icon ? 0 : top, marginBottom: 8 }}>
        {title}
      </T>
      {children ? (
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
          {children}
        </T>
      ) : null}
    </>
  );
}

/** code6: one box per digit over a hidden input. */
export function CodeBoxes({ value, onChange }: { value: string; onChange: (t: string) => void }) {
  const { c } = useTheme();
  const input = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(true);
  return (
    <Pressable onPress={() => input.current?.focus()} style={[s.code, { marginBottom: 20 }]} accessibilityLabel="6-digit code">
      {Array.from({ length: 6 }, (_, i) => {
        const on = focused && i === Math.min(value.length, 5);
        return (
          <View key={i} style={[s.codeBox, { backgroundColor: c.field, borderColor: on ? c.text : c.fieldBorder }, on ? { boxShadow: `0 0 0 1px ${c.text}` } : null]}>
            <Text style={[s.codeDigit, { color: c.text }]}>{value[i] ?? ""}</Text>
          </View>
        );
      })}
      <TextInput
        ref={input}
        value={value}
        onChangeText={(t) => onChange(t.replace(/\D/g, "").slice(0, 6))}
        keyboardType="number-pad"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        autoFocus
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        caretHidden
        style={s.hiddenInput}
      />
    </Pressable>
  );
}

/** matching-code: the 6 digits both devices show in mode 2. */
export function MatchingCode({ code }: { code: string }) {
  const { c } = useTheme();
  return (
    <View style={s.code} accessible accessibilityLabel={`Matching code ${code.split("").join(" ")}`}>
      {code.split("").map((d, i) => (
        <View key={i} style={[s.codeBox, s.bigBox, { backgroundColor: c.field, borderColor: c.fieldBorder }, i === 2 ? { marginRight: 12 } : null]}>
          <Text style={[s.bigDigit, { color: c.text }]}>{d}</Text>
        </View>
      ))}
    </View>
  );
}

/** M30: shown once. Continue stays secondary until the key is saved. */
export function RecoveryKeyView({ recoveryKey, onDone }: { recoveryKey: string; onDone: () => void }) {
  const { c } = useTheme();
  const [saved, setSaved] = useState(false);
  const groups = recoveryKey.split("-");
  const rows = Array.from({ length: Math.ceil(groups.length / 3) }, (_, i) => groups.slice(i * 3, i * 3 + 3));
  return (
    <>
      <Intro icon="key" title="Save your recovery key">
        If you lose every device, this key and your email are the only way back in.
      </Intro>
      <Card style={{ marginBottom: 16 }}>
        <View style={s.rkey} accessible accessibilityLabel={`Recovery key ${recoveryKey}`}>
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
      <InsetNote icon="alert">Store it somewhere safe and offline: a password manager or a printed copy. We can’t recover it for you.</InsetNote>
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label="Save or copy…"
          variant={saved ? "outline" : "primary"}
          icon="copy"
          onPress={() =>
            Share.share({ message: `Pernce recovery key: ${recoveryKey}` })
              .then((r) => r.action === Share.sharedAction && setSaved(true))
              .catch(() => {})
          }
        />
        <Button label="Continue" variant={saved ? "primary" : "outline"} onPress={onDone} />
      </Actions>
    </>
  );
}

/** A warning card (M33b, M34b, M34c): `--warning` border and glyph. */
export function WarnCard({ title, children }: { title: string; children: ReactNode }) {
  const { c } = useTheme();
  return (
    <Card style={{ flexDirection: "row", gap: 12, alignItems: "flex-start", borderColor: c.warning }}>
      <IconButton icon="alert" size="sm" iconColor={c.warning} label={title} />
      <View style={{ flex: 1 }}>
        <T variant="label">{title}</T>
        <T variant="caption" color={c.mute}>
          {children}
        </T>
      </View>
    </Card>
  );
}

const s = StyleSheet.create({
  code: { flexDirection: "row", gap: 8 },
  codeBox: { flex: 1, height: 60, borderRadius: radius.md, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  codeDigit: { fontFamily: FONT["500"], fontSize: 24, lineHeight: 32 },
  bigBox: { height: 64 },
  bigDigit: { fontFamily: FONT["600"], fontSize: 28, lineHeight: 34, fontVariant: ["tabular-nums"] },
  hiddenInput: { position: "absolute", width: 1, height: 1, opacity: 0 },
  rkey: { gap: 8 },
  rkeyRow: { flexDirection: "row", gap: 8 },
  rkeyCell: { flex: 1, borderRadius: radius.sm, paddingVertical: 12, alignItems: "center" },
  rkeyText: { fontFamily: FONT.mono, fontSize: 15, lineHeight: 20, letterSpacing: 0.5 },
});
