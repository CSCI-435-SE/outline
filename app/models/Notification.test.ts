import i18n from "i18next";
import { NotificationEventType } from "@shared/types";
import stores from "~/stores";
import Notification from "./Notification";

describe("Notification model", () => {
  describe("eventText", () => {
    it("names the detected credential types", () => {
      const notification = new Notification(
        {
          id: "1",
          event: NotificationEventType.CredentialDetected,
          data: { credentialTypes: ["AWS Access Key ID", "GitHub Token"] },
        },
        stores.notifications
      );

      expect(notification.eventText(i18n.t)).toBe(
        "saved a possible AWS Access Key ID, GitHub Token in"
      );
    });

    it("does not throw when credential types are missing", () => {
      const notification = new Notification(
        {
          id: "2",
          event: NotificationEventType.CredentialDetected,
          data: {},
        },
        stores.notifications
      );

      expect(() => notification.eventText(i18n.t)).not.toThrow();
    });

    it.each([
      [
        NotificationEventType.ReviewRequested,
        undefined,
        "requested your review of",
      ],
      [NotificationEventType.ReviewCompleted, true, "approved"],
      [NotificationEventType.ReviewCompleted, false, "requested changes to"],
    ])(
      "describes the %s notification (approved: %s)",
      (event, approved, text) => {
        const notification = new Notification(
          {
            id: `review-${event}-${String(approved)}`,
            event,
            data: approved === undefined ? {} : { approved },
          },
          stores.notifications
        );

        expect(notification.eventText(i18n.t)).toBe(text);
      }
    );
  });
});
