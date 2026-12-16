import type { Server } from "socket.io";
import { vi } from "vitest";
import { DocumentReviewStatus, TeamPreference } from "@shared/types";
import { buildDocument, buildTeam, buildUser } from "@server/test/factories";
import WebsocketsProcessor from "./WebsocketsProcessor";

const ip = "127.0.0.1";

function mockSocketio() {
  const emit = vi.fn();
  const to = vi.fn().mockReturnValue({ emit });
  return { socketio: { to } as unknown as Server, emit };
}

async function buildReviewedDocument(
  reviewStatus: DocumentReviewStatus,
  workflowEnabled = true
) {
  const team = await buildTeam();
  team.setPreference(TeamPreference.ReviewWorkflow, workflowEnabled);
  await team.save();
  const author = await buildUser({ teamId: team.id });
  const reviewer = await buildUser({ teamId: team.id });
  const document = await buildDocument({
    teamId: team.id,
    userId: author.id,
    reviewStatus,
    reviewerId: reviewer.id,
    reviewRequestedById: author.id,
  });
  return { author, reviewer, document };
}

describe("WebsocketsProcessor review updates", () => {
  it.each([
    ["documents.review_approved", DocumentReviewStatus.Approved],
    [
      "documents.review_changes_requested",
      DocumentReviewStatus.ChangesRequested,
    ],
  ] as const)(
    "should send the review status for %s",
    async (name, reviewStatus) => {
      const { reviewer, document } = await buildReviewedDocument(reviewStatus);
      const { socketio, emit } = mockSocketio();

      await new WebsocketsProcessor().perform(
        {
          name,
          documentId: document.id,
          collectionId: document.collectionId,
          teamId: document.teamId,
          actorId: reviewer.id,
          data: { reviewerId: reviewer.id },
          ip,
        },
        socketio
      );

      expect(emit).toHaveBeenCalledWith(
        "documents.update",
        expect.objectContaining({
          id: document.id,
          reviewStatus,
          reviewerId: reviewer.id,
        })
      );
    }
  );

  it("should send the review status when a review is requested", async () => {
    const { author, reviewer, document } = await buildReviewedDocument(
      DocumentReviewStatus.InReview
    );
    const { socketio, emit } = mockSocketio();

    await new WebsocketsProcessor().perform(
      {
        name: "documents.review_requested",
        documentId: document.id,
        collectionId: document.collectionId,
        teamId: document.teamId,
        actorId: author.id,
        data: { reviewerId: reviewer.id, previousReviewerId: null },
        ip,
      },
      socketio
    );

    expect(emit).toHaveBeenCalledWith(
      "documents.update",
      expect.objectContaining({
        reviewStatus: DocumentReviewStatus.InReview,
        reviewerId: reviewer.id,
        reviewRequestedById: author.id,
      })
    );
  });

  it("should send the review status with edits to the document", async () => {
    const { author, document } = await buildReviewedDocument(
      DocumentReviewStatus.Draft
    );
    const { socketio, emit } = mockSocketio();

    await new WebsocketsProcessor().perform(
      {
        name: "documents.update",
        documentId: document.id,
        collectionId: document.collectionId!,
        teamId: document.teamId,
        actorId: author.id,
        createdAt: new Date().toISOString(),
        ip,
      },
      socketio
    );

    expect(emit).toHaveBeenCalledWith(
      "documents.update",
      expect.objectContaining({ reviewStatus: DocumentReviewStatus.Draft })
    );
  });

  it("should not send review fields when the workflow is off", async () => {
    const { reviewer, document } = await buildReviewedDocument(
      DocumentReviewStatus.Approved,
      false
    );
    const { socketio, emit } = mockSocketio();

    await new WebsocketsProcessor().perform(
      {
        name: "documents.review_approved",
        documentId: document.id,
        collectionId: document.collectionId,
        teamId: document.teamId,
        actorId: reviewer.id,
        data: { reviewerId: reviewer.id },
        ip,
      },
      socketio
    );

    const data = emit.mock.calls[0][1];
    expect(data.id).toEqual(document.id);
    expect(data).not.toHaveProperty("reviewStatus");
    expect(data).not.toHaveProperty("reviewerId");
  });
});
