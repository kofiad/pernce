// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from "react";
import { db } from "../db/client";
import { serverUrl, syncV2, DEFAULT_SYNC_SERVER } from "../lib/syncV2";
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
      setError(syncMessage(e));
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
        <Intro title="Start over scheduled">
          To protect your account, the start over runs on {when.toLocaleString()}. Until then, any device still linked can cancel it. Reopen Pernce after that time to finish and get your new recovery key.
        </Intro>
        <InsetNote icon="info">Nothing is erased yet. If you still have a linked device, you can cancel this from its Sync screen.</InsetNote>
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label="Finish starting over"
            loading={busy}
            onPress={() =>
              run(async () => {
                const res = await continueStartOver(syncV2);
                if ("scheduled" in res) setStep({ kind: "scheduled", at: res.startOverAt });
                else setStep({ kind: "show-key", key: res.recoveryKey });
              })
            }
          />
          <Button label="Done" variant="text" onPress={onDone} />
        </Actions>
      </>
    );
  }

  if (step.kind === "email") {
    const title = mode === "create" ? "Create a sync account" : mode === "add" ? "Add this browser" : mode === "recover" ? "Recover your sync" : "Start over";
    const lead =
      mode === "create"
        ? "We’ll email you a code. You won’t need a password: other devices join by scanning a code from this one."
        : mode === "add"
          ? "We’ll email you a code, then ask for your recovery key. Your other devices stay linked."
          : mode === "recover"
            ? "For when no linked device is left. You’ll need your email and recovery key."
            : "For when you’ve lost every device and your recovery key. It erases your cloud copy.";
    return (
      <>
        <Intro title={title}>{lead}</Intro>
        <Field label="Email" value={email} onChangeText={setEmail} lead="mail" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" textContentType="username" />
        {askServer ? <Field label="Sync server" value={server} onChangeText={setServerField} lead="globe" autoCapitalize="none" autoCorrect={false} keyboardType="url" /> : null}
        {error ? <ErrorCard title="That didn’t work">{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label="Send code"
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
          {mode === "create" && onSwitch ? <Button label="I already sync on another device" variant="text" onPress={() => onSwitch("link")} /> : null}
          {add && onCancel ? <Button label="Cancel" variant="text" onPress={onCancel} /> : null}
        </Actions>
      </>
    );
  }

  if (step.kind === "code") {
    return (
      <>
        <Intro icon="mail" title="Check your email">
          We’ve emailed a code to {step.email}.
        </Intro>
        <CodeBoxes value={code} onChange={setCode} />
        <T variant="caption" color={c.mute}>
          Didn’t get it?{" "}
          <Link
            small
            label="Send a new code"
            onPress={() =>
              run(async () => {
                if (mode === "create") await startCreateAccount(syncV2, step.email);
                else if (mode === "recover" || mode === "add") await startRecovery(syncV2, step.email);
                else await requestStartOver(syncV2, step.email);
              })
            }
          />
        </T>
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label="Continue"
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
          <Button label="Back" variant="text" onPress={() => setStep({ kind: "email" })} />
        </Actions>
      </>
    );
  }

  if (step.kind === "recovery-key") {
    return (
      <>
        <Intro title="Enter your recovery key">
          The 52 characters you saved when you set up sync.{add ? " Lost it? On a device that already syncs, open Sync → Make a new recovery key." : ""}
        </Intro>
        <Field label="Recovery key" value={recoveryKey} onChangeText={setRecoveryKey} lead="key" autoCapitalize="characters" autoCorrect={false} />
        <Group style={{ marginBottom: 16 }}>
          <Row
            title="Log out all other devices"
            sub={add ? "Only if a device was lost or stolen." : "Recommended if a device was lost or stolen."}
            chevron={false}
            right={<Toggle value={logOutOthers} onChange={setLogOutOthers} label="Log out all other devices" />}
          />
        </Group>
        <InsetNote icon="info">
          {logOutOthers
            ? "Changes from the last 30 days come back from the server. Older ones are only on your devices and backups."
            : "Changes from the last 30 days arrive now. For older history, open Pernce on another of your devices afterwards."}
        </InsetNote>
        {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
        <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
          <Button
            label={add ? "Add this browser" : "Recover"}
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
              label="Back"
              variant="text"
              onPress={() => {
                setCode("");
                setError(null);
                setStep({ kind: "email" });
              }}
            />
          ) : null}
          {onSwitch && !add ? <Button label="Lost the key too?" variant="text" onPress={() => onSwitch("start-over")} /> : null}
        </Actions>
      </>
    );
  }

  return (
    <>
      <Intro icon="trash" iconColor={c.negativeText} title="Start over?">
        This erases your cloud copy and logs out every device. Data on each device stays, and this device’s data is uploaded again. You’ll get a new recovery key.
      </Intro>
      <WarnCard title="Only if everything is lost">Every other device will show “The cloud copy was reset” and need linking again.</WarnCard>
      {error ? <ErrorCard title="That didn’t work" style={{ marginTop: 16 }}>{error}</ErrorCard> : null}
      <Actions style={{ marginTop: "auto", paddingTop: 24 }}>
        <Button
          label="Erase and start over"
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
        <Button label="Cancel" variant="text" onPress={onDone} />
      </Actions>
    </>
  );
}
