/* oxlint-disable */
import { vi } from "vitest";
import { DocumentReviewStatus } from "@shared/types";
import stores from "~/stores";
import { client } from "~/utils/ApiClient";
import { AuthorizationError } from "~/utils/errors";

describe("DocumentsStore#archive", () => {
  const archivedAt = new Date().toISOString();

  beforeEach(() => {
    vi.mocked(client.post).mockClear();
  });

  test("should send the reason and store it on the document", async () => {
    const document = stores.documents.add({
      id: "doc-with-reason",
      title: "Old guide",
    });
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        id: document.id,
        archivedAt,
        archivedReason: "Superseded by the new guide",
      },
      policies: [],
    });

    await document.archive("Superseded by the new guide");

    expect(client.post).toHaveBeenCalledWith("/documents.archive", {
      id: document.id,
      reason: "Superseded by the new guide",
    });
    expect(document.isArchived).toBe(true);
    expect(document.archivedReason).toBe("Superseded by the new guide");
  });

  test("should not send a reason when none is given", async () => {
    const document = stores.documents.add({
      id: "doc-without-reason",
      title: "Old guide",
    });
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        id: document.id,
        archivedAt,
        archivedReason: null,
      },
      policies: [],
    });

    await document.archive();

    expect(client.post).toHaveBeenCalledWith("/documents.archive", {
      id: document.id,
      reason: undefined,
    });
    expect(document.isArchived).toBe(true);
    expect(document.archivedReason).toBeNull();
  });
});

describe("DocumentsStore review workflow", () => {
  beforeEach(() => {
    vi.mocked(client.post).mockReset();
  });

  const build = (id: string, fields: Record<string, unknown> = {}) =>
    stores.documents.add({ id, title: "Security policy", ...fields });

  test("requestReview should send the reviewer and store the new state", async () => {
    const document = build("doc-request-review");
    vi.mocked(client.post).mockResolvedValueOnce({
      data: {
        id: document.id,
        reviewStatus: "in_review",
        reviewerId: "user-reviewer",
        reviewRequestedById: "user-author",
      },
      policies: [],
    });

    await document.requestReview("user-reviewer");

    expect(client.post).toHaveBeenCalledWith("/documents.request_review", {
      id: document.id,
      reviewerId: "user-reviewer",
    });
    expect(document.reviewStatus).toBe("in_review");
    expect(document.reviewerId).toBe("user-reviewer");
  });

  test.each([
    ["approve", "/documents.approve", "approved"],
    ["requestChanges", "/documents.request_changes", "changes_requested"],
  ] as const)(
    "%s should call %s and store the new status",
    async (method, path, status) => {
      const document = build(`doc-${method}`, {
        reviewStatus: "in_review",
        reviewerId: "user-reviewer",
      });
      vi.mocked(client.post).mockResolvedValueOnce({
        data: { id: document.id, reviewStatus: status },
        policies: [],
      });

      await document[method]();

      expect(client.post).toHaveBeenCalledWith(path, { id: document.id });
      expect(document.reviewStatus).toBe(status);
    }
  );

  test.each(["requestReview", "approve", "requestChanges"] as const)(
    "%s should leave the document unchanged when the request fails",
    async (method) => {
      const document = build(`doc-${method}-error`, {
        reviewStatus: "in_review",
        reviewerId: "user-reviewer",
      });
      vi.mocked(client.post).mockRejectedValueOnce(new Error("Forbidden"));

      await expect(
        method === "requestReview"
          ? document.requestReview("user-other")
          : document[method]()
      ).rejects.toThrow("Forbidden");

      expect(document.reviewStatus).toBe("in_review");
      expect(document.reviewerId).toBe("user-reviewer");
    }
  );
});

describe("DocumentsStore#addFromWebsocket", () => {
  const seed = (id: string, fields: Record<string, unknown> = {}) => {
    stores.documents.add({
      id,
      title: "Policy",
      reviewStatus: DocumentReviewStatus.InReview,
      reviewerId: "user-reviewer",
      ...fields,
    });
    stores.policies.add({ id, abilities: { review: true } });
  };

  afterEach(() => {
    stores.policies.clear();
  });

  test("should show the new review status", () => {
    seed("doc-ws-status");

    stores.documents.addFromWebsocket({
      id: "doc-ws-status",
      reviewStatus: DocumentReviewStatus.Approved,
    });

    expect(stores.documents.get("doc-ws-status")?.reviewStatus).toBe(
      DocumentReviewStatus.Approved
    );
  });

  test("should drop the policies when the review status changes", () => {
    seed("doc-ws-policy-status");

    stores.documents.addFromWebsocket({
      id: "doc-ws-policy-status",
      reviewStatus: DocumentReviewStatus.Approved,
    });

    expect(stores.policies.get("doc-ws-policy-status")).toBeUndefined();
  });

  test("should drop the policies when the reviewer changes", () => {
    seed("doc-ws-policy-reviewer");

    stores.documents.addFromWebsocket({
      id: "doc-ws-policy-reviewer",
      reviewStatus: DocumentReviewStatus.InReview,
      reviewerId: "user-other",
    });

    expect(stores.policies.get("doc-ws-policy-reviewer")).toBeUndefined();
  });

  test("should keep the policies when the review did not change", () => {
    seed("doc-ws-same");

    stores.documents.addFromWebsocket({
      id: "doc-ws-same",
      title: "Policy, edited",
      reviewStatus: DocumentReviewStatus.InReview,
      reviewerId: "user-reviewer",
    });

    expect(stores.policies.get("doc-ws-same")).toBeDefined();
    expect(stores.documents.get("doc-ws-same")?.title).toBe("Policy, edited");
  });

  test("should keep the policies when review fields are not sent", () => {
    seed("doc-ws-off");

    stores.documents.addFromWebsocket({ id: "doc-ws-off", title: "Edited" });

    expect(stores.policies.get("doc-ws-off")).toBeDefined();
    expect(stores.documents.get("doc-ws-off")?.reviewStatus).toBe(
      DocumentReviewStatus.InReview
    );
  });

  test("should treat a missing and an empty status as the same", () => {
    seed("doc-ws-null", { reviewStatus: undefined, reviewerId: undefined });

    stores.documents.addFromWebsocket({
      id: "doc-ws-null",
      reviewStatus: null,
      reviewerId: null,
    });

    expect(stores.policies.get("doc-ws-null")).toBeDefined();
  });
});

describe("DocumentsStore review decisions that are refused", () => {
  const message = "This document is no longer waiting for your review";

  beforeEach(() => {
    vi.mocked(client.post).mockReset();
  });

  test.each(["approve", "requestChanges"] as const)(
    "%s should refresh the document and pass the error on",
    async (method) => {
      const document = stores.documents.add({
        id: `doc-refused-${method}`,
        title: "Policy",
        reviewStatus: DocumentReviewStatus.InReview,
        reviewerId: "user-reviewer",
      });
      vi.mocked(client.post)
        .mockRejectedValueOnce(new AuthorizationError(message))
        .mockResolvedValueOnce({
          data: {
            document: {
              id: document.id,
              title: "Policy",
              reviewStatus: DocumentReviewStatus.Approved,
            },
          },
          policies: [],
        });

      await expect(document[method]()).rejects.toThrow(message);

      expect(client.post).toHaveBeenLastCalledWith(
        "/documents.info",
        expect.objectContaining({ id: document.id })
      );
      expect(document.reviewStatus).toBe(DocumentReviewStatus.Approved);
    }
  );

  test("should not refresh the document for other errors", async () => {
    const document = stores.documents.add({
      id: "doc-refused-other",
      title: "Policy",
      reviewStatus: DocumentReviewStatus.InReview,
    });
    vi.mocked(client.post).mockRejectedValueOnce(new Error("Network error"));

    await expect(document.approve()).rejects.toThrow("Network error");

    expect(client.post).toHaveBeenCalledTimes(1);
  });
});
