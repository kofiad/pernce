// SPDX-License-Identifier: AGPL-3.0-only
import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { BackupSavedPrompt, useBackupExport } from "../components/BackupSaved";
import { Icon } from "../components/Icon";
import { RecoveryKeyView } from "../components/RecoveryKeyView";
import { Actions, Button, Card, ErrorCard, Field, Group, GroupLabel, Inline, InsetNote, NavHeader, Note, Row, Screen, T } from "../components/ui";
import {
  exportTransactionsCsv,
  importBackup,
  importTransactionsCsv,
  type ImportReport,
} from "../data/backup";
import { lastExportStarted } from "../data/backupReminder";
import { cloudBackupsOn } from "../data/cloudBackup";
import { countTransactions } from "../data/transactions";
import { db } from "../db/client";
import { shortDate, translateError } from "../i18n";
import { cloudBackupsSupported } from "../lib/cloudBackups";
import { useData } from "../lib/hooks";
import { useT } from "../lib/i18n";
import { pickTextFile, shareTextFile, stampedName } from "../lib/files";
import { restoreErrorOf, usePasskeyOpens, withPasskey } from "../components/CloudRestore";
import { canBackUp, lastEncryptedBackup, newBackupRecoveryKey, type NewBackupKey, pickEncryptedBackup, restoreBackup, shareEncryptedBackup } from "../lib/encryptedBackups";
import { useTheme } from "../lib/theme";
import { showAlert } from "../lib/alert";

function Lines({ title, color, lines }: { title: string; color: string; lines: string[] }) {
  const { c } = useTheme();
  const t = useT();
  if (lines.length === 0) return null;
  return (
    <View style={{ gap: 4, marginTop: 12 }}>
      <T variant="label" color={color}>
        {title} ({lines.length})
      </T>
      {lines.slice(0, 50).map((m, i) => (
        <T key={i} variant="caption" color={c.mute}>
          • {m}
        </T>
      ))}
      {lines.length > 50 ? (
        <T variant="caption" color={c.mute}>
          {t.data.andMore(lines.length - 50)}
        </T>
      ) : null}
    </View>
  );
}

function Report({ report }: { report: ImportReport }) {
  const { c } = useTheme();
  const t = useT();
  const { counts } = report;
  const parts = [
    counts.accounts && t.data.accountsCount(counts.accounts),
    counts.categories && t.data.categoriesCount(counts.categories),
    t.data.transactionsCount(counts.transactions),
    counts.budgets && t.data.budgetsCount(counts.budgets),
    counts.rates && t.data.ratesCount(counts.rates),
  ].filter(Boolean);
  return (
    <Card inset style={{ marginTop: 16 }}>
      <Inline gap={8}>
        <Icon name="check" color={c.text} variant="s" />
        <T variant="label">{t.data.imported(t.data.kinds[report.kind])}</T>
      </Inline>
      <T variant="caption" color={c.mute} style={{ marginTop: 6 }}>
        {parts.join(" · ")}
      </T>
      <Lines title={t.data.changedToFit} color={c.warning} lines={report.adjusted} />
      <Lines title={t.data.notImported} color={c.negativeText} lines={report.skipped} />
    </Card>
  );
}

/** M25 Your data: export and import both ways. JSON is a full,
 * round-trippable backup; CSV is transactions only. */
export default function DataScreen() {
  const { c } = useTheme();
  const t = useT();
  const rows = useData(countTransactions);
  const exportedAt = useData(lastExportStarted);
  const [busy, setBusy] = useState<string | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const backup = useBackupExport();
  const backedUpAt = useData(() => lastEncryptedBackup());
  const backupsOn = useData(cloudBackupsOn);
  const [newKey, setNewKey] = useState<NewBackupKey | null>(null);
  const [restoring, setRestoring] = useState<{ name: string; bytes: Uint8Array } | null>(null);
  const [restoreKey, setRestoreKey] = useState("");
  const [restoreError, setRestoreError] = useState<{ title: string; body: string } | null>(null);
  const passkeyOpens = usePasskeyOpens(restoring?.bytes ?? null);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      showAlert(t.common.somethingWentWrong, translateError(e, t));
    } finally {
      setBusy(null);
    }
  }

  const exportCsv = () =>
    run("csv", () =>
      shareTextFile(stampedName("pernce-transactions", "csv"), exportTransactionsCsv(db), "text/csv", "public.comma-separated-values-text"),
    );

  const importJson = () =>
    run("import-json", async () => {
      const file = await pickTextFile(["application/json", "text/plain", "*/*"]);
      if (!file) return;
      let json: unknown;
      try {
        json = JSON.parse(file.text);
      } catch {
        throw new Error(t.data.invalidJson(file.name));
      }
      setReport(importBackup(db, json));
    });

  const importCsv = () =>
    run("import-csv", async () => {
      const file = await pickTextFile(["text/csv", "text/comma-separated-values", "text/plain", "*/*"]);
      if (!file) return;
      setReport(importTransactionsCsv(db, file.text));
    });

  /** M25d: the first time on a device without a recovery key, make one and
   * show it once (M30); the file follows. */
  const backUp = () =>
    run("backup", async () => {
      if (!(await canBackUp())) return setNewKey(newBackupRecoveryKey());
      await shareEncryptedBackup();
    });

  const pickRestore = () =>
    run("restore", async () => {
      const file = await pickEncryptedBackup();
      if (!file) return;
      setRestoreKey("");
      setRestoreError(null);
      setRestoring(file);
    });

  const spinner = (key: string) => (busy === key ? <ActivityIndicator color={c.stone} /> : undefined);

  if (newKey) {
    return (
      <Screen narrow>
        <NavHeader parent={{ label: t.settings.title, href: "/settings" }} title={t.data.title} />
        <RecoveryKeyView
          recoveryKey={newKey.text}
          onDone={() => {
            newKey.keep();
            setNewKey(null);
            void run("backup", shareEncryptedBackup);
          }}
        />
      </Screen>
    );
  }

  if (restoring) {
    return (
      <Screen narrow>
        <NavHeader title={t.data.restoreTitle} onBack={() => setRestoring(null)} />
        <T variant="bodySm" color={c.mute} style={{ marginBottom: 24 }}>
          {t.data.restoreFile(restoring.name)}
        </T>
        <Field label={t.data.recoveryKeyLabel} value={restoreKey} onChangeText={setRestoreKey} lead="key" autoCapitalize="characters" autoCorrect={false} />
        <InsetNote icon="info">{t.data.restoreNote}</InsetNote>
        {restoreError ? (
          <ErrorCard title={restoreError.title} style={{ marginTop: 16 }}>
            {restoreError.body}
          </ErrorCard>
        ) : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={t.data.restore}
            disabled={restoreKey.replace(/[\s-]/g, "").length < 52}
            onPress={() => {
              try {
                setReport(restoreBackup(restoring.bytes, restoreKey));
                setRestoring(null);
              } catch (e) {
                setRestoreError(restoreErrorOf(e, t));
              }
            }}
          />
          {passkeyOpens ? (
            <Button
              label={t.backups.usePasskey}
              variant="outline"
              icon="face"
              loading={busy === "passkey"}
              onPress={() => {
                const file = restoring;
                setRestoreError(null);
                setBusy("passkey");
                void withPasskey(file.bytes, (opener) => restoreBackup(file.bytes, opener))
                  .then((report) => {
                    if (!report) return;
                    setReport(report);
                    setRestoring(null);
                  })
                  .catch((e: unknown) => setRestoreError(restoreErrorOf(e, t)))
                  .finally(() => setBusy(null));
              }}
            />
          ) : null}
          <Button label={t.data.cancel} variant="text" onPress={() => setRestoring(null)} />
        </Actions>
      </Screen>
    );
  }

  return (
    <Screen narrow>
      <NavHeader parent={{ label: t.settings.title, href: "/settings" }} title={t.data.title} />
      <GroupLabel first>{t.data.export}</GroupLabel>
      <Card style={{ marginBottom: 12 }}>
        <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
          <Icon name="lock" color={c.text} />
          <View style={{ flex: 1 }}>
            <T variant="bodyBold">{t.data.encryptedTitle}</T>
            <T variant="caption" color={c.mute}>
              {t.data.encryptedBody}
            </T>
          </View>
        </Inline>
        <Button label={t.data.backUpNow} icon="upload" onPress={backUp} loading={busy === "backup"} />
        {backedUpAt ? (
          <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
            {t.data.lastBackup(shortDate(new Date(backedUpAt), t))}
          </T>
        ) : null}
      </Card>
      {cloudBackupsSupported ? (
        <Group style={{ marginBottom: 12 }}>
          <Row icon="cloud" title={t.backups.automatic} value={backupsOn ? t.backups.on : t.backups.off} onPress={() => router.push("/backups")} />
        </Group>
      ) : null}
      <Card style={{ marginBottom: 12 }}>
        <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
          <Icon name="file" color={c.text} />
          <View style={{ flex: 1 }}>
            <T variant="bodyBold">{t.data.fullBackup}</T>
            <T variant="caption" color={c.mute}>
              {t.data.fullBackupBody}
            </T>
          </View>
        </Inline>
        {backup.asking ? (
          <BackupSavedPrompt onAnswer={backup.answer} />
        ) : (
          <Button label={t.data.exportBackup} variant="outline" icon="upload" onPress={backup.start} loading={backup.exporting} />
        )}
        {exportedAt ? (
          <T variant="caption" color={c.stone} style={{ marginTop: 12 }}>
            {t.data.lastExport(shortDate(new Date(exportedAt), t))}
          </T>
        ) : null}
      </Card>
      <Card>
        <Inline style={{ marginBottom: 12, alignItems: "flex-start" }}>
          <Icon name="list" color={c.text} />
          <View style={{ flex: 1 }}>
            <T variant="bodyBold">{t.data.csvTitle}</T>
            <T variant="caption" color={c.mute}>
              {t.data.csvBody(rows.toLocaleString("en-US"), rows)}
            </T>
          </View>
        </Inline>
        <Button label={t.data.exportCsv} variant="outline" icon="upload" onPress={exportCsv} loading={busy === "csv"} />
      </Card>

      <GroupLabel>{t.data.import}</GroupLabel>
      <Group>
        <Row icon="download" title={t.data.restoreEncrypted} right={spinner("restore")} onPress={pickRestore} />
        <Row icon="download" title={t.data.importJson} right={spinner("import-json")} onPress={importJson} />
        <Row icon="download" title={t.data.importCsv} right={spinner("import-csv")} onPress={importCsv} />
      </Group>
      {report ? <Report report={report} /> : null}
      <Note icon="shield" style={{ marginTop: 16 }}>
        {t.data.privacy}
      </Note>
      {Platform.OS === "web" ? (
        <Note icon="alert" style={{ marginTop: 8 }}>
          {t.data.browserStorage}
        </Note>
      ) : null}
    </Screen>
  );
}
