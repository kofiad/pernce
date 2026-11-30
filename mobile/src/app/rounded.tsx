import { useEffect } from "react";
import { RoundedAmounts } from "../components/RoundedAmounts";
import { NavHeader, Screen } from "../components/ui";
import { notifyChange } from "../data/changes";
import { markRoundingReviewed, roundingReviewPending } from "../data/precision";
import { db } from "../db/client";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";

/** M25b Rounded amounts: what rounding changed, from Your data or the bell.
 * Seeing it clears the notification, also if more arrives meanwhile. */
export default function RoundedScreen() {
  const t = useT();
  const pending = useData(roundingReviewPending);
  useEffect(() => {
    if (!pending) return;
    markRoundingReviewed(db);
    notifyChange();
  }, [pending]);
  return (
    <Screen narrow>
      <NavHeader parent={{ label: t.data.title, href: "/data" }} title={t.rounding.title} />
      <RoundedAmounts />
    </Screen>
  );
}
