// SPDX-License-Identifier: AGPL-3.0-only
import { Pressable, StyleSheet, View } from "react-native";
import { useT } from "../lib/i18n";
import { toggleNotificationPanel, useNotifications } from "../lib/notifications";
import { FONT, radius, useTheme } from "../lib/theme";
import { Icon } from "./Icon";
import { T } from "./ui/display";
import { hoverTint, isHovered } from "./ui/styles";

/** Marks the bell, so a press on it isn't a press outside the panel. */
export const BELL_ID = "notification-bell";

/** The 36px plate, with a dot while something needs attention. */
function Plate({ on }: { on: boolean }) {
  const { c } = useTheme();
  return (
    <View style={[s.plate, { backgroundColor: c.soft }]}>
      <Icon name="bell" color={c.softText} variant="s" />
      {on ? <View style={[s.dot, { backgroundColor: c.warning, borderColor: c.canvas }]} /> : null}
    </View>
  );
}

/** notification-bell: in the tabs' headers (M05c, M06a) and the rail
 * (W01c); `row` is the sidebar's (W01b). */
export function NotificationBell({ row }: { row?: boolean }) {
  const { c } = useTheme();
  const t = useT();
  const count = useNotifications().length;
  const common = {
    testID: BELL_ID,
    accessibilityRole: "button",
    accessibilityLabel: t.notifications.bell(count),
    onPress: toggleNotificationPanel,
  } as const;
  if (row) {
    return (
      <Pressable {...common} style={(state) => [s.row, hoverTint(c, state)]}>
        <Plate on={count > 0} />
        <T variant="bodySm" color={c.stone} style={s.rowLabel}>
          {t.notifications.title}
        </T>
      </Pressable>
    );
  }
  return (
    <Pressable {...common} style={(state) => [s.target, { opacity: state.pressed ? 0.7 : isHovered(state) ? 0.88 : 1 }]}>
      <Plate on={count > 0} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  // 44px to touch, 36px in the layout.
  target: { width: 44, height: 44, margin: -4, alignItems: "center", justifyContent: "center", borderRadius: radius.full },
  plate: { width: 36, height: 36, alignItems: "center", justifyContent: "center", borderRadius: radius.full },
  // A 10px dot and its 2px ring.
  dot: { position: "absolute", top: 0, right: 0, width: 14, height: 14, borderWidth: 2, borderRadius: radius.full },
  row: { flexDirection: "row", alignItems: "center", gap: 8, height: 44, paddingHorizontal: 8, borderRadius: radius.full },
  rowLabel: { fontFamily: FONT["600"], fontSize: 15, lineHeight: 20 },
});
