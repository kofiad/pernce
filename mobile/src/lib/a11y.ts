// SPDX-License-Identifier: AGPL-3.0-only
import { Platform } from "react-native";

/**
 * The on/off state of a role="button" picker (a segment, a swatch, a chip).
 * VoiceOver and TalkBack read accessibilityState's selected; react-native-web
 * ignores accessibilityState, and aria-selected isn't valid on a button, so the
 * web gets aria-pressed (a toggle button). Spread it onto the Pressable (#69).
 */
export function pressedState(on: boolean): { accessibilityState: { selected: boolean }; "aria-pressed"?: boolean } {
  return Platform.OS === "web"
    ? { accessibilityState: { selected: on }, "aria-pressed": on }
    : { accessibilityState: { selected: on } };
}
