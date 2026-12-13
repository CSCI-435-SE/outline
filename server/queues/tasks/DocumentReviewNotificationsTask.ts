import { NotificationEventType, TeamPreference } from "@shared/types";
import { Document, Notification, Team, User } from "@server/models";
import type { DocumentEvent } from "@server/types";
import { canUserAccessDocument } from "@server/utils/permissions";
import { BaseTask, TaskPriority } from "./base/BaseTask";

/**
 * Notifies the reviewer when a review is requested from them, and the person
 * who requested the review when the reviewer approves or requests changes.
 * In-app only, review notifications have no email.
 */
export default class DocumentReviewNotificationsTask extends BaseTask<DocumentEvent> {
  public async perform(event: DocumentEvent) {
    const [document, team] = await Promise.all([
      Document.findByPk(event.documentId),
      Team.findByPk(event.teamId),
    ]);
    if (!document || !team?.getPreference(TeamPreference.ReviewWorkflow)) {
      return;
    }

    let recipientId: string | null;
    let type: NotificationEventType;
    if (event.name === "documents.review_requested") {
      recipientId = event.data.reviewerId;
      type = NotificationEventType.ReviewRequested;
    } else if (
      event.name === "documents.review_approved" ||
      event.name === "documents.review_changes_requested"
    ) {
      recipientId = document.reviewRequestedById;
      type = NotificationEventType.ReviewCompleted;
    } else {
      return;
    }

    // Nobody is notified about their own action.
    if (!recipientId || recipientId === event.actorId) {
      return;
    }

    // Deleted users are not found, suspended users and users who can no
    // longer open the document are skipped.
    const recipient = await User.findByPk(recipientId);
    if (
      !recipient ||
      recipient.isSuspended ||
      !recipient.subscribedToEventType(type) ||
      !(await canUserAccessDocument(recipient, document.id))
    ) {
      return;
    }

    await Notification.create({
      event: type,
      userId: recipient.id,
      actorId: event.actorId,
      teamId: event.teamId,
      documentId: document.id,
      data:
        type === NotificationEventType.ReviewCompleted
          ? { approved: event.name === "documents.review_approved" }
          : undefined,
    });
  }

  public get options() {
    return {
      priority: TaskPriority.Background,
    };
  }
}
