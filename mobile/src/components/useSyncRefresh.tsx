// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { RefreshControl } from "react-native";
import { useData } from "../lib/hooks";
import { requestSync } from "../lib/syncV2";
import { useTheme } from "../lib/theme";
import { getV2Status } from "../sync/v2/store";

/** Pull-to-refresh that syncs, for scroll views on screens that show synced
 * data. Undefined when sync is off, so there's nothing to pull. */
export function useSyncRefresh() {
  const { c } = useTheme();
  const on = useData(getV2Status).state === "on";
  const [refreshing, setRefreshing] = useState(false);
  if (!on) return undefined;
  return (
    <RefreshControl
      refreshing={refreshing}
      tintColor={c.primary}
      colors={[c.primary]}
      onRefresh={async () => {
        setRefreshing(true);
        try {
          await requestSync();
        } finally {
          setRefreshing(false);
        }
      }}
    />
  );
}
