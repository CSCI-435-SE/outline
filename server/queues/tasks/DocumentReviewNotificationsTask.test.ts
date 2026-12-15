import {
  DocumentReviewStatus,
  NotificationEventType,
  TeamPreference,
} from "@shared/types";
import type { Document, Team, User } from "@server/models";
import { Notification } from "@server/models";
import { buildDocument, buildTeam, buildUser } from "@server/test/factories";
import DocumentReviewNotificationsTask from "./DocumentReviewNotificationsTask";

const ip = "127.0.0.1";

describe("DocumentReviewNotificationsTask", () => {
  let team: Team;
  let author: User;
  let reviewer: User;
  let document: Document;

  beforeEach(async () => {
    team = await buildTeam();
    team.setPreference(TeamPreference.ReviewWorkflow, true);
    await team.save();
    author = await buildUser({ teamId: team.id });
    reviewer = await buildUser({ teamId: team.id });
    document = await buildDocument({
      teamId: team.id,
      userId: author.id,
      reviewStatus: DocumentReviewStatus.InReview,
      reviewerId: reviewer.id,
      reviewRequestedById: author.id,
    });
  });

  function requested(actor = author, doc = document) {
    return new DocumentReviewNotificationsTask().perform({
      name: "documents.review_requested",
      documentId: doc.id,
      collectionId: doc.collectionId,
      teamId: team.id,
      actorId: actor.id,
      data: { reviewerId: reviewer.id, previousReviewerId: null },
      ip,
    });
  }

  function decided(
    name: "documents.review_approved" | "documents.review_changes_requested",
    actor = reviewer
  ) {
    return new DocumentReviewNotificationsTask().perform({
      name,
      documentId: document.id,
      collectionId: document.collectionId,
      teamId: team.id,
      actorId: actor.id,
      data: { reviewerId: reviewer.id },
      ip,
    });
  }

  const notificationsFor = (user: User) =>
    Notification.findAll({ where: { userId: user.id } });

  it("notifies the reviewer when a review is requested", async () => {
    await requested();

    const notifications = await notificationsFor(reviewer);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].event).toEqual(
      NotificationEventType.ReviewRequested
    );
    expect(notifications[0].actorId).toEqual(author.id);
    expect(notifications[0].documentId).toEqual(document.id);
  });

  it.each([
    ["documents.review_approved", true],
    ["documents.review_changes_requested", false],
  ] as const)("notifies the requester for %s", async (name, approved) => {
    await decided(name);

    const notifications = await notificationsFor(author);
    expect(notifications).toHaveLength(1);
    expect(notifications[0].event).toEqual(
      NotificationEventType.ReviewCompleted
    );
    expect(notifications[0].actorId).toEqual(reviewer.id);
    expect(notifications[0].data).toEqual({ approved });
  });

  it("does not notify anyone else", async () => {
    const other = await buildUser({ teamId: team.id });
    await requested();
    await decided("documents.review_approved");

    expect(await notificationsFor(other)).toHaveLength(0);
  });

  it("does not notify people about their own action", async () => {
    await requested(reviewer);
    await decided("documents.review_approved", author);

    expect(await notificationsFor(reviewer)).toHaveLength(0);
    expect(await notificationsFor(author)).toHaveLength(0);
  });

  it("does not notify a suspended reviewer", async () => {
    await reviewer.update({ suspendedAt: new Date() });
    await requested();

    expect(await notificationsFor(reviewer)).toHaveLength(0);
  });

  it("does not notify a deleted requester", async () => {
    await author.destroy();
    await decided("documents.review_approved");

    expect(await notificationsFor(author)).toHaveLength(0);
  });

  it("does not notify someone who can no longer open the document", async () => {
    const privateDraft = await buildDocument({
      teamId: team.id,
      userId: author.id,
      collectionId: null,
      reviewStatus: DocumentReviewStatus.InReview,
      reviewerId: reviewer.id,
      reviewRequestedById: author.id,
    });
    await requested(author, privateDraft);

    expect(await notificationsFor(reviewer)).toHaveLength(0);
  });

  it("does not notify users who turned the notification off", async () => {
    reviewer.setNotificationEventType(
      NotificationEventType.ReviewRequested,
      false
    );
    await reviewer.save();
    author.setNotificationEventType(
      NotificationEventType.ReviewCompleted,
      false
    );
    await author.save();

    await requested();
    await decided("documents.review_approved");

    expect(await notificationsFor(reviewer)).toHaveLength(0);
    expect(await notificationsFor(author)).toHaveLength(0);
  });

  it("does not notify anyone while the workflow is turned off", async () => {
    team.setPreference(TeamPreference.ReviewWorkflow, false);
    await team.save();

    await requested();
    await decided("documents.review_approved");

    expect(await notificationsFor(reviewer)).toHaveLength(0);
    expect(await notificationsFor(author)).toHaveLength(0);
  });
});
