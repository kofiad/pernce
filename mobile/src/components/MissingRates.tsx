// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useT } from "../lib/i18n";
import { FONT, useTheme } from "../lib/theme";
import { Icon } from "./Icon";
import { T } from "./ui/display";

/** rate-note (M05g): which currencies a total leaves out because they have
 * no exchange rate. Opens Exchange rates. Nothing if none are missing. */
export function MissingRates({ currencies, style }: { currencies: readonly string[]; style?: StyleProp<ViewStyle> }) {
  const { c } = useTheme();
  const t = useT();
  if (currencies.length === 0) return null;
  const text = t.rates.notIncluded([...currencies]);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${text}. ${t.rates.setRates}`}
      onPress={() => router.push("/rates")}
      hitSlop={8}
      style={({ pressed }) => [s.row, { opacity: pressed ? 0.7 : 1 }, style]}
    >
      <Icon name="alert" color={c.warning} variant="xs" />
      <T variant="caption" color={c.mute} style={s.text}>
        {text} ·{" "}
        <T variant="caption" color={c.link} style={{ fontFamily: FONT["600"] }}>
          {t.rates.setRates}
        </T>
      </T>
    </Pressable>
  );
}

/** A caption about the rates a figure or chart uses (M05i, M10c). */
export function RateCaption({ children }: { children: string }) {
  const { c } = useTheme();
  return (
    <View style={s.row}>
      <Icon name="info" color={c.mute} variant="xs" />
      <T variant="caption" color={c.mute} style={s.text}>
        {children}
      </T>
    </View>
  );
}

/** For totals with past amounts in them: what they leave out, then whether
 * any of it was converted at an estimated rate. */
export function RateNotes({
  missing,
  estimated,
  style,
}: {
  missing: readonly string[];
  estimated: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useT();
  if (missing.length === 0 && !estimated) return null;
  return (
    <View style={[s.notes, style]}>
      <MissingRates currencies={missing} />
      {estimated ? <RateCaption>{t.rates.estimated}</RateCaption> : null}
    </View>
  );
}

const s = StyleSheet.create({
  notes: { gap: 8 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  text: { flex: 1 },
});
