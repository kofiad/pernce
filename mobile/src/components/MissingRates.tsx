import { router } from "expo-router";
import { Pressable, StyleSheet, type StyleProp, type ViewStyle } from "react-native";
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

const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  text: { flex: 1 },
});
