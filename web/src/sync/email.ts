// SPDX-License-Identifier: AGPL-3.0-only
import type { TLSSocket } from "node:tls";
import { SyncHttpError } from "./errors";

export type EmailMessage = { subject: string; text: string };
export type Mailer = (to: string, message: EmailMessage) => Promise<void>;

/** What the SMTP mailer reads from the environment. */
export type MailEnv = {
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  /** Any SMTP server; defaults to Gmail. */
  SMTP_HOST?: string;
  /** Defaults to 465 (implicit TLS); 587 and other ports use STARTTLS. */
  SMTP_PORT?: string;
  NODE_ENV?: string;
};

/** Sends through an SMTP server (Gmail unless SMTP_HOST says otherwise) with an app password
 * (https://support.google.com/accounts/answer/185833), which needs 2-step
 * verification on the Google account. Gmail allows about 500 emails a day,
 * plenty for a few people. Without SMTP_USER and SMTP_PASSWORD, development
 * (NODE_ENV=development, which `pnpm run dev` sets) prints the email to the
 * server log instead, and everything else refuses (503) rather than pretend
 * a code was sent. nodemailer is loaded on first send, so hosts that never
 * mail don't pay for it at start-up. */
export function smtpMailer(env: MailEnv): Mailer {
  return async (to, { subject, text }) => {
    const user = env.SMTP_USER;
    const pass = env.SMTP_PASSWORD;
    if (!user || !pass) {
      if (env.NODE_ENV === "development") {
        console.info(`[sync email] to ${to}: ${subject}\n${text}`);
        return;
      }
      throw new SyncHttpError(503, "email_unavailable", "Email isn't set up on this server yet.");
    }
    try {
      const { createTransport } = await import("nodemailer");
      const host = env.SMTP_HOST || "smtp.gmail.com";
      const port = Number(env.SMTP_PORT) || 465;
      const secure = port === 465;
      const connection = secure ? await connectTls(host, port) : undefined;
      const transport = createTransport({ host, port, secure, connection, secured: secure, auth: { user, pass } });
      // Gmail rewrites any other From address to the account's own.
      await transport.sendMail({ from: `Pernce <${user}>`, to, subject, text });
    } catch (err) {
      console.error("SMTP send failed:", err);
      throw new SyncHttpError(503, "email_unavailable", "Couldn't send the email. Try again shortly.");
    }
  };
}

const CONNECT_TIMEOUT_MS = 15_000;

/** A TLS connection made by host name. nodemailer looks the name up and
 * connects to the address, which Workers refuse for TLS
 * (docs/web-deployment.md, "Email on Workers"). */
async function connectTls(host: string, port: number): Promise<TLSSocket> {
  const { connect } = await import("node:tls");
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, servername: host });
    const fail = (err: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error(`No answer from ${host}:${port}`)), CONNECT_TIMEOUT_MS);
    socket.once("error", fail);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      socket.off("error", fail);
      resolve(socket);
    });
  });
}

export function verifyEmailMessage(code: string): EmailMessage {
  return {
    subject: `${code} is your Pernce code`,
    text: `Enter this code in the Pernce app to finish turning on sync:\n\n${code}\n\nIt expires in 15 minutes. If you didn't sign up, ignore this email.`,
  };
}

export function alreadyRegisteredMessage(): EmailMessage {
  return {
    subject: "You already have a Pernce sync account",
    text:
      "Someone tried to create a Pernce sync account with this email, but it already has one. " +
      "To add a device, link it from a device that's already syncing (Sync → Linked devices → Link a device), " +
      "or recover with your recovery key. If this wasn't you, ignore this email.",
  };
}

export function recoverCodeMessage(code: string): EmailMessage {
  return {
    subject: `${code} is your Pernce recovery code`,
    text:
      `Enter this code in the Pernce app, then your recovery key, to get back into sync:\n\n${code}\n\n` +
      `It expires in 15 minutes. If you didn't ask for this, ignore this email: without your recovery key, the code alone opens nothing.`,
  };
}

export function startOverCodeMessage(code: string): EmailMessage {
  return {
    subject: `${code} is your Pernce start-over code`,
    text:
      `Someone asked to start your Pernce sync over. This erases your cloud copy and logs out every device ` +
      `(the data on your devices stays). Only enter this code if you lost every device and your recovery key:\n\n${code}\n\n` +
      `It expires in 15 minutes. If this wasn't you, ignore this email and keep your recovery key safe.`,
  };
}

export const deviceLinkedMessage = (name: string): EmailMessage => ({
  subject: "A new device was linked to your Pernce sync",
  text: `"${name}" was linked to your Pernce sync account. If this wasn't you, open Pernce on one of your devices, go to Sync → Linked devices, log it out, and make a new recovery key.`,
});

export const deviceRemovedMessage = (names: string[]): EmailMessage => ({
  subject: "A device was logged out of your Pernce sync",
  text: `${names.map((n) => `"${n}"`).join(", ")} ${names.length === 1 ? "was" : "were"} logged out of your Pernce sync account. If this wasn't you, recover with your recovery key and choose "Log out all other devices".`,
});

export const recoveryKeyChangedMessage = (): EmailMessage => ({
  subject: "Your Pernce recovery key was changed",
  text: "A linked device made a new recovery key for your Pernce sync account. The old one no longer works. If this wasn't you, log out the devices you don't recognize from Sync → Linked devices, and make a new recovery key.",
});

export const recoveredMessage = (name: string): EmailMessage => ({
  subject: "A device was added with your Pernce recovery key",
  text: `"${name}" joined your Pernce sync account with your recovery key. If this wasn't you, your recovery key has leaked: recover again with "Log out all other devices" and make a new one.`,
});

export const startedOverMessage = (): EmailMessage => ({
  subject: "Your Pernce cloud copy was reset",
  text: "Your Pernce sync was started over: the cloud copy was erased and every device was logged out. The data on your devices is untouched. If this wasn't you, someone can read your email: secure it, then start over again.",
});

export const startOverScheduledMessage = (atMs: number): EmailMessage => ({
  subject: "A start over is scheduled for your Pernce sync",
  text:
    `Someone asked to start your Pernce sync over. It will run on ${new Date(atMs).toUTCString()}, erasing your cloud copy and logging out every device ` +
    `(the data on your devices stays). If this wasn't you, open Pernce on any device still linked and cancel it from Sync before then.`,
});

export const startOverCancelledMessage = (): EmailMessage => ({
  subject: "A scheduled start over was cancelled",
  text: "The start over scheduled for your Pernce sync was cancelled from one of your devices. Nothing was erased. If you didn't cancel it, your devices are still linked and your data is safe.",
});

export const startOverStaleMessage = (): EmailMessage => ({
  subject: "A scheduled start over couldn't run",
  text: "The start over scheduled for your Pernce sync was dropped: while it waited, one of your linked devices changed your sync keys. Nothing was erased. If you still want to start over, ask again from the device that asked.",
});

export const idleDeviceMessage = (name: string): EmailMessage => ({
  subject: "A linked device hasn't synced in 90 days",
  text: `"${name}" is still linked to your Pernce sync account but hasn't synced for 90 days. If you no longer use it, log it out from Sync → Linked devices.`,
});
