import type { Job } from "bull";
import type Mail from "nodemailer/lib/mailer";
import SMTPTransport from "nodemailer/lib/smtp-transport";
import type { Transaction } from "sequelize";
import { UserRole } from "@shared/types";
import WelcomeEmail from "@server/emails/templates/WelcomeEmail";
import env from "@server/env";
import { EmailSetting } from "@server/models";
import { taskQueue } from "@server/queues";
import { sequelize } from "@server/storage/database";
import { buildAdmin } from "@server/test/factories";
import Logger from "@server/logging/Logger";
import { initI18n } from "@server/utils/i18n";
import type EmailTask from "./EmailTask";

type EmailTaskProps = Parameters<EmailTask["perform"]>[0];

interface QueuedTask {
  name: string;
  props: EmailTaskProps;
}

interface Delivery {
  /** The options the SMTP transport that sent the message was created with. */
  options: SMTPTransport.Options;
  /** The from address of the message. */
  from: Mail.Options["from"];
}

const deliveries: Delivery[] = [];
const queued: QueuedTask[] = [];

/** What the SMTP server reports for a message, accepted or not. */
const sentInfo: SMTPTransport.SentMessageInfo = {
  envelope: { from: "", to: [] },
  messageId: "<test@example.com>",
  accepted: [],
  rejected: [],
  pending: [],
  response: "250 OK",
};

/** Hosts that refuse every message, with the error the transport reports. */
const failingHosts = new Map<string, Error>();

/** The options of every transport that tried and failed to send. */
const failedAttempts: SMTPTransport.Options[] = [];

// The queue is not processed in tests, so hold each job until the test runs
// it, as the worker would pick it up some time after it was queued.
void taskQueue().process(async (job: Job<QueuedTask>) => {
  queued.push(job.data);
});

const welcomeProps = {
  to: "user@example.com",
  role: UserRole.Member,
  teamUrl: env.URL,
};

/**
 * Runs the oldest queued email as EmailTask.perform does. The template is
 * constructed directly because the template registry cannot look templates up
 * by name under Vitest.
 *
 * @returns a promise that resolves once the email has been handed to SMTP.
 */
async function runNextQueuedEmail() {
  const task = queued.shift();
  expect(task).toEqual({
    name: "EmailTask",
    props: { templateName: "WelcomeEmail", props: welcomeProps },
  });
  await new WelcomeEmail(welcomeProps).send();
}

/**
 * Queues a welcome email and runs it straight away.
 *
 * @returns a promise that resolves once the email has been handed to SMTP.
 */
async function sendWelcomeEmail() {
  await queueWelcomeEmail();
  await runNextQueuedEmail();
}

/**
 * Queues a welcome email without sending it.
 *
 * @returns a promise that resolves once the email is on the queue.
 */
async function queueWelcomeEmail() {
  await new WelcomeEmail(welcomeProps).schedule();
}

/**
 * The most recent message handed to SMTP.
 *
 * @returns the delivery, failing the test if nothing was sent.
 */
function lastDelivery(): Delivery {
  const delivery = deliveries.at(-1);
  expect(delivery).toBeDefined();
  if (!delivery) {
    throw new Error("No email was sent");
  }
  return delivery;
}

// email_settings is installation-wide and other test files truncate it, so
// hold an advisory lock for this file's tests to run them one file at a time.
// The key must match every test file that writes the table.
let emailSettingsLock: Transaction;

beforeAll(async () => {
  emailSettingsLock = await sequelize.transaction();
  await sequelize.query(
    "SELECT pg_advisory_xact_lock(hashtext('email_settings'))",
    { transaction: emailSettingsLock }
  );
}, 60_000);

afterAll(async () => {
  await emailSettingsLock.rollback();
});

describe("EmailTask email settings", () => {
  beforeAll(async () => {
    // The worker loads translations at startup; email subjects need them.
    await initI18n();
  });

  beforeEach(async () => {
    deliveries.length = 0;
    queued.length = 0;
    failingHosts.clear();
    failedAttempts.length = 0;
    await EmailSetting.destroy({ where: {}, truncate: true });

    // Only the network send is replaced; the transport is still created by
    // the mailer with whatever options it chooses.
    vi.spyOn(SMTPTransport.prototype, "send").mockImplementation(
      function (this: SMTPTransport, mail, callback) {
        const failure = this.options.host
          ? failingHosts.get(this.options.host)
          : undefined;
        if (failure) {
          failedAttempts.push({ ...this.options });
          callback(failure, sentInfo);
          return;
        }
        deliveries.push({ options: { ...this.options }, from: mail.data.from });
        callback(null, sentInfo);
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("AC1: a saved change applies to the next email", () => {
    it("uses the saved host and port", async () => {
      const admin = await buildAdmin();
      await sendWelcomeEmail();

      await EmailSetting.create({
        key: "host",
        value: "smtp.admin.example.com",
        updatedById: admin.id,
      });
      await EmailSetting.create({
        key: "port",
        value: 2525,
        updatedById: admin.id,
      });
      await sendWelcomeEmail();

      const { options } = lastDelivery();
      expect(options.host).toEqual("smtp.admin.example.com");
      expect(options.port).toEqual(2525);
    });

    it("uses the saved from address", async () => {
      const admin = await buildAdmin();
      await sendWelcomeEmail();

      await EmailSetting.create({
        key: "fromEmail",
        value: "admin@example.com",
        updatedById: admin.id,
      });
      await sendWelcomeEmail();

      expect(lastDelivery().from).toMatchObject({
        address: "admin@example.com",
      });
    });

    it("keeps the username from the environment", async () => {
      const admin = await buildAdmin();
      await EmailSetting.create({
        key: "host",
        value: "smtp.admin.example.com",
        updatedById: admin.id,
      });
      await sendWelcomeEmail();

      const { options } = lastDelivery();
      expect(options.host).toEqual("smtp.admin.example.com");
      expect(options.auth?.user).toEqual(env.SMTP_USERNAME);
    });
  });

  describe("AC3: with no saved settings the environment is used", () => {
    it("uses the environment host, port and from address", async () => {
      await sendWelcomeEmail();

      const { options, from } = lastDelivery();
      expect(options.host).toEqual(env.SMTP_HOST);
      expect(options.port).toEqual(env.SMTP_PORT);
      expect(from).toMatchObject({ address: env.SMTP_FROM_EMAIL });
    });

    it("returns to the environment once saved settings are removed", async () => {
      const admin = await buildAdmin();
      await EmailSetting.create({
        key: "host",
        value: "smtp.admin.example.com",
        updatedById: admin.id,
      });
      await EmailSetting.create({
        key: "fromEmail",
        value: "admin@example.com",
        updatedById: admin.id,
      });
      await sendWelcomeEmail();

      await EmailSetting.destroy({ where: {}, truncate: true });
      await sendWelcomeEmail();

      const { options, from } = lastDelivery();
      expect(options.host).toEqual(env.SMTP_HOST);
      expect(from).toMatchObject({ address: env.SMTP_FROM_EMAIL });
    });
  });

  describe("AC6: a queued email uses the settings in effect at send time", () => {
    it("uses settings saved after the email was queued", async () => {
      const admin = await buildAdmin();
      await queueWelcomeEmail();

      await EmailSetting.create({
        key: "host",
        value: "smtp.admin.example.com",
        updatedById: admin.id,
      });
      await EmailSetting.create({
        key: "port",
        value: 2525,
        updatedById: admin.id,
      });
      await EmailSetting.create({
        key: "fromEmail",
        value: "admin@example.com",
        updatedById: admin.id,
      });
      await runNextQueuedEmail();

      const { options, from } = lastDelivery();
      expect(options.host).toEqual("smtp.admin.example.com");
      expect(options.port).toEqual(2525);
      expect(from).toMatchObject({ address: "admin@example.com" });
    });

    it("uses the environment when a saved setting is removed after queueing", async () => {
      const admin = await buildAdmin();
      await EmailSetting.create({
        key: "host",
        value: "smtp.admin.example.com",
        updatedById: admin.id,
      });
      await queueWelcomeEmail();

      await EmailSetting.destroy({ where: {}, truncate: true });
      await runNextQueuedEmail();

      expect(lastDelivery().options.host).toEqual(env.SMTP_HOST);
    });
  });

  describe("AC4: a failing saved host fails the send as today", () => {
    const password = "smtp-test-password-6c1f";
    let originalPassword: string | undefined;

    beforeEach(() => {
      originalPassword = env.SMTP_PASSWORD;
      env.SMTP_PASSWORD = password;
    });

    afterEach(() => {
      env.SMTP_PASSWORD = originalPassword;
    });

    it("throws the transport error so the queue retries", async () => {
      const admin = await buildAdmin();
      const transportError = unreachableHostError(
        "smtp.unreachable.example.com"
      );
      failingHosts.set("smtp.unreachable.example.com", transportError);
      await EmailSetting.create({
        key: "host",
        value: "smtp.unreachable.example.com",
        updatedById: admin.id,
      });

      await queueWelcomeEmail();
      await expect(runNextQueuedEmail()).rejects.toBe(transportError);
      expect(deliveries).toHaveLength(0);
    });

    it("logs the failure without the SMTP password", async () => {
      const admin = await buildAdmin();
      const errorSpy = vi.spyOn(Logger, "error");
      const warnSpy = vi.spyOn(Logger, "warn");
      const infoSpy = vi.spyOn(Logger, "info");
      const debugSpy = vi.spyOn(Logger, "debug");
      const transportError = unreachableHostError(
        "smtp.unreachable.example.com"
      );
      failingHosts.set("smtp.unreachable.example.com", transportError);
      await EmailSetting.create({
        key: "host",
        value: "smtp.unreachable.example.com",
        updatedById: admin.id,
      });

      await queueWelcomeEmail();
      await expect(runNextQueuedEmail()).rejects.toBe(transportError);

      // The password was in play: the failing transport authenticated with it.
      expect(failedAttempts.at(-1)).toMatchObject({ auth: { pass: password } });

      expect(errorSpy).toHaveBeenCalledWith(
        `Error sending email to ${welcomeProps.to}`,
        transportError
      );
      const calls: unknown[][] = [
        ...errorSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...infoSpy.mock.calls,
        ...debugSpy.mock.calls,
      ];
      const logged = calls
        .map((args) => args.map(describeLogArgument).join(" "))
        .join("\n");
      expect(logged).toContain("smtp.unreachable.example.com");
      expect(logged).not.toContain(password);
    });
  });

  describe("AC5: removing a bad saved host recovers", () => {
    it("fails with the bad host, then uses the environment host", async () => {
      const admin = await buildAdmin();
      const transportError = unreachableHostError(
        "smtp.unreachable.example.com"
      );
      failingHosts.set("smtp.unreachable.example.com", transportError);
      await EmailSetting.create({
        key: "host",
        value: "smtp.unreachable.example.com",
        updatedById: admin.id,
      });

      await queueWelcomeEmail();
      await expect(runNextQueuedEmail()).rejects.toBe(transportError);
      expect(failedAttempts.at(-1)?.host).toEqual(
        "smtp.unreachable.example.com"
      );

      await EmailSetting.destroy({ where: { key: "host" } });
      await sendWelcomeEmail();

      expect(deliveries).toHaveLength(1);
      expect(lastDelivery().options.host).toEqual(env.SMTP_HOST);
    });
  });
});

/**
 * The error nodemailer reports when a host cannot be resolved.
 *
 * @param host the host that could not be reached.
 * @returns the error.
 */
function unreachableHostError(host: string) {
  return Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), {
    code: "EDNS",
    command: "CONN",
  });
}

/**
 * Turns one argument of a logger call into the text that could be written.
 *
 * @param arg the argument.
 * @returns its text, including an error's message and stack.
 */
function describeLogArgument(arg: unknown): string {
  if (arg instanceof Error) {
    return `${arg.message} ${arg.stack ?? ""} ${JSON.stringify(arg)}`;
  }
  return typeof arg === "string" ? arg : JSON.stringify(arg);
}
