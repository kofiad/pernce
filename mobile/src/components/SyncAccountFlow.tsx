// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { db } from "../db/client";
import { serverUrl, syncV2, DEFAULT_SYNC_SERVER } from "../lib/syncV2";
import { useT } from "../lib/i18n";
import { useTheme } from "../lib/theme";
import { setServer } from "../sync/state";
import { continueStartOver, finishCreateAccount, finishRecovery, finishStartOver, pendingStartOver, requestStartOver, startCreateAccount, startRecovery } from "../sync/v2/account";
import { CodeBoxes, Intro, RecoveryKeyView, syncMessage, WarnCard } from "./SyncParts";
import { Actions, Button, ErrorCard, Field, Group, InsetNote, Link, Row, T, Toggle } from "./ui";

/** The email-code flows of sync v2 (docs/design M27, M28, M30, M35, M37,
 * W35, W35a): create an account, recover with the recovery key, start over,
 * and "add": a browser joining with the recovery key while the other devices
 * stay linked (#77). "add" is recovery with its own words and defaults.
 * `replaces`: this device's old id, if it lost its keys and links again.
 * Every path ends in `onDone`. */

export type AccountMode = "create" | "recover" | "start-over" | "add";

type Step =
  | { kind: "email" }
  | { kind: "code"; email: string }
  | { kind: "recovery-key"; email: string; code: string }
  | { kind: "confirm-start-over"; email: string; code: string }
  | { kind: "scheduled"; at: number }
  | { kind: "show-key"; key: string };

export function SyncAccountFlow({ mode, replaces = null, onDone, onCancel, onSwitch }: { mode: AccountMode; replaces?: string | null; onDone: () => void; onCancel?: () => void; onSwitch?: (mode: AccountMode | "link") => void }) {
  const { c } = useTheme();
  const t = useT();
  const a = t.sync.account;
  // A start over left waiting out its delay on this device resumes here (D6).
  const [step, setStep] = useState<Step>(() => {
    const pending = mode === "start-over" ? pendingStartOver(syncV2) : null;
    return pending ? { kind: "scheduled", at: pending.startOverAt } : { kind: "email" };
  });
  const [email, setEmail] = useState("");
  const [server, setServerField] = useState(serverUrl() ?? "");
  const [code, setCode] = useState("");
  const [recoveryKey, setRecoveryKey] = useState("");
  const [logOutOthers, setLogOutOthers] = useState(mode !== "add");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(syncMessage(e, t));
    } finally {
      setBusy(false);
    }
  }

  const askServer = !DEFAULT_SYNC_SERVER;
  const add = mode === "add";

  if (step.kind === "show-key") return <RecoveryKeyView recoveryKey={step.key} onDone={onDone} />;

  if (step.kind === "scheduled") {
    const when = new Date(step.at);
    return (
      <>
        <Intro title={a.scheduledTitle}>{a.scheduledBody(when.toLocaleString(t.locale))}</Intro>
        <InsetNote icon="info">{a.scheduledNote}</InsetNote>
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={a.finish}
            loading={busy}
            onPress={() =>
              run(async () => {
                const res = await continueStartOver(syncV2);
                if ("scheduled" in res) setStep({ kind: "scheduled", at: res.startOverAt });
                else setStep({ kind: "show-key", key: res.recoveryKey });
              })
            }
          />
          <Button label={t.sync.done} variant="text" onPress={onDone} />
        </Actions>
      </>
    );
  }

  if (step.kind === "email") {
    return (
      <>
        <Intro title={a.heading[mode]}>{a.lead[mode]}</Intro>
        <Field label={a.email} value={email} onChangeText={setEmail} lead="mail" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="username" />
        {askServer ? <Field label={a.server} value={server} onChangeText={setServerField} lead="globe" autoCapitalize="none" autoCorrect={false} keyboardType="url" /> : null}
        {error ? <ErrorCard title={t.sync.didntWork}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={a.sendCode}
            loading={busy}
            disabled={!email.includes("@") || (askServer && !/^https?:\/\//.test(server))}
            onPress={() =>
              run(async () => {
                if (askServer) setServer(db, server);
                if (mode === "create") await startCreateAccount(syncV2, email);
                else if (mode === "recover" || mode === "add") await startRecovery(syncV2, email);
                else await requestStartOver(syncV2, email);
                setStep({ kind: "code", email });
              })
            }
          />
          {mode === "create" && onSwitch ? <Button label={a.alreadySync} variant="text" onPress={() => onSwitch("link")} /> : null}
          {add && onCancel ? <Button label={t.common.cancel} variant="text" onPress={onCancel} /> : null}
        </Actions>
      </>
    );
  }

  if (step.kind === "code") {
    return (
      <>
        <Intro icon="mail" title={a.checkEmail}>
          {a.emailed(step.email)}
        </Intro>
        <CodeBoxes value={code} onChange={setCode} />
        <T variant="caption" color={c.mute}>
          {a.noCode}{" "}
          <Link
            small
            label={a.newCode}
            onPress={() =>
              run(async () => {
                if (mode === "create") await startCreateAccount(syncV2, step.email);
                else if (mode === "recover" || mode === "add") await startRecovery(syncV2, step.email);
                else await requestStartOver(syncV2, step.email);
              })
            }
          />
        </T>
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={t.common.continue}
            loading={busy}
            disabled={code.length !== 6}
            onPress={() => {
              if (mode === "recover" || mode === "add") return setStep({ kind: "recovery-key", email: step.email, code });
              if (mode === "start-over") return setStep({ kind: "confirm-start-over", email: step.email, code });
              return run(async () => {
                const { recoveryKey: key } = await finishCreateAccount(syncV2, step.email, code);
                setStep({ kind: "show-key", key });
              });
            }}
          />
          <Button label={t.common.back} variant="text" onPress={() => setStep({ kind: "email" })} />
        </Actions>
      </>
    );
  }

  if (step.kind === "recovery-key") {
    return (
      <>
        <Intro title={a.enterKey}>
          {a.enterKeyBody}
          {add ? ` ${a.lostKeyHint}` : ""}
        </Intro>
        <Field label={a.recoveryKey} value={recoveryKey} onChangeText={setRecoveryKey} lead="key" autoCapitalize="characters" autoCorrect={false} />
        <Group style={{ marginBottom: 16 }}>
          <Row
            title={a.logOutOthers}
            sub={add ? a.logOutOthersAdd : a.logOutOthersRecover}
            chevron={false}
            right={<Toggle value={logOutOthers} onChange={setLogOutOthers} label={a.logOutOthers} />}
          />
        </Group>
        <InsetNote icon="info">
          {logOutOthers ? a.outcomeLogOut : a.outcomeKeep}
        </InsetNote>
        {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={add ? a.heading.add : a.recover}
            loading={busy}
            disabled={recoveryKey.replace(/[\s-]/g, "").length < 52}
            onPress={() =>
              run(async () => {
                await finishRecovery(syncV2, step.email, step.code, recoveryKey, { logOutOthers, replaces });
                onDone();
              })
            }
          />
          {add ? (
            // A code works once, even with a wrong key: back to a new one.
            <Button
              label={t.common.back}
              variant="text"
              onPress={() => {
                setCode("");
                setError(null);
                setStep({ kind: "email" });
              }}
            />
          ) : null}
          {onSwitch && !add ? <Button label={a.lostKey} variant="text" onPress={() => onSwitch("start-over")} /> : null}
        </Actions>
      </>
    );
  }

  return (
    <>
      <Intro icon="trash" iconColor={c.negativeText} title={a.confirmTitle}>
        {a.confirmBody}
      </Intro>
      <WarnCard title={a.confirmWarn}>{a.confirmWarnBody}</WarnCard>
      {error ? <ErrorCard title={t.sync.didntWork} style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label={a.erase}
          variant="dangerPrimary"
          loading={busy}
          onPress={() =>
            run(async () => {
              const res = await finishStartOver(syncV2, step.email, step.code);
              if ("scheduled" in res) setStep({ kind: "scheduled", at: res.startOverAt });
              else setStep({ kind: "show-key", key: res.recoveryKey });
            })
          }
        />
        <Button label={t.common.cancel} variant="text" onPress={onDone} />
      </Actions>
    </>
  );
}
