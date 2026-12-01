import { useState } from "react";
import { View } from "react-native";
import { exportOriginalAmountsCsv, roundedAmounts, roundedBalances, type RoundedAmount } from "../data/precision";
import { db } from "../db/client";
import { dateLabel, monthYear, translateError, type Messages } from "../i18n";
import { showAlert } from "../lib/alert";
import { shareTextFile, stampedName } from "../lib/files";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { Actions, Button, Group, GroupLabel, ListRow, Screen, T } from "./ui";

/** "980.50" as "980.50", "1500.75" as "1,500.75". Text, so it stays exact. */
const grouped = (amount: string) => amount.replace(/^-?\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ",")).replace(/^-/, "−");

function what(c: RoundedAmount, t: Messages) {
  if (c.collection !== "budget") return t.rounding.fields[c.field];
  return t.rounding.budget;
}

/** What it belongs to, as it is now: "Ramen · Sep 14 · Suica". */
function where(c: RoundedAmount, t: Messages) {
  const date = c.date && (c.collection === "budget" ? monthYear(new Date(`${c.date}T00:00:00`), t) : dateLabel(c.date, t));
  const parts = [c.name, date, c.collection === "transaction" ? c.account : null].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : t.rounding.gone;
}

/** What rounding changed (M25a, M25b). With `onContinue` it ends in
 * "Continue" as well. */
export function RoundedAmounts({ onContinue }: { onContinue?: () => void }) {
  const { c } = useTheme();
  const t = useT();
  const { count, shown } = useData(roundedAmounts);
  const balances = useData(roundedBalances);
  const [busy, setBusy] = useState(false);

  async function exportCsv() {
    setBusy(true);
    try {
      await shareTextFile(
        stampedName("pernce-original-amounts", "csv"),
        exportOriginalAmountsCsv(db),
        "text/csv",
        "public.comma-separated-values-text",
      );
    } catch (e) {
      showAlert(t.common.somethingWentWrong, translateError(e, t));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View>
      <T variant="bodySm" color={c.mute} style={{ marginBottom: 12 }}>
        {t.rounding.body}
      </T>
      {balances.length > 0 ? (
        <>
          <GroupLabel>{t.rounding.balances}</GroupLabel>
          <Group>
            {balances.map((b) => (
              <ListRow
                key={b.accountId}
                title={b.name ?? t.rounding.gone}
                right={t.rounding.change(b.currency, grouped(b.before), grouped(b.after))}
                last
              />
            ))}
          </Group>
          <T variant="caption" color={c.stone} style={{ marginTop: 8 }}>
            {t.rounding.balancesBody}
          </T>
        </>
      ) : null}
      <GroupLabel>{t.rounding.count(count)}</GroupLabel>
      <Group>
        {shown.map((r) => (
          <ListRow
            key={`${r.collection}-${r.rowId}-${r.field}-${r.oldValue}`}
            title={what(r, t)}
            sub={where(r, t)}
            right={t.rounding.change(r.currency, grouped(r.before), grouped(r.after))}
            last
          />
        ))}
      </Group>
      {count > shown.length ? (
        <T variant="caption" color={c.stone} style={{ marginTop: 8 }}>
          {t.rounding.more(count - shown.length)}
        </T>
      ) : null}
      <Actions style={{ marginTop: 28 }}>
        {onContinue ? <Button label={t.rounding.continue} onPress={onContinue} /> : null}
        <Button label={t.rounding.exportCsv} variant="outline" icon="upload" loading={busy} onPress={exportCsv} />
      </Actions>
    </View>
  );
}

/** M25a: shown once instead of the app, after the update that rounded
 * something. */
export function RoundingReview({ onContinue }: { onContinue: () => void }) {
  const t = useT();
  return (
    <Screen narrow edges={["top", "bottom"]}>
      <T variant="title" style={{ marginTop: 24, marginBottom: 12 }}>
        {t.rounding.heading}
      </T>
      <RoundedAmounts onContinue={onContinue} />
    </Screen>
  );
}
