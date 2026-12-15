import { readFile } from "node:fs/promises";
import path from "node:path";
import { faker } from "@faker-js/faker";
import { addMinutes, subDays } from "date-fns";
import FormData from "form-data";
import {
  CollectionPermission,
  DocumentPermission,
  DocumentReviewStatus,
  StatusFilter,
  TeamPreference,
  UserRole,
} from "@shared/types";
import { TextHelper } from "@shared/utils/TextHelper";
import { DocumentValidation } from "@shared/validations";
import { createContext } from "@server/context";
import { parser } from "@server/editor";
import type { Group, User } from "@server/models";
import {
  Collection,
  Document,
  View,
  Revision,
  UserMembership,
  SearchQuery,
  Event,
  GroupMembership,
  Relationship,
} from "@server/models";
import { RelationshipType } from "@server/models/Relationship";
import { DocumentHelper } from "@server/models/helpers/DocumentHelper";
import DocumentImportTask from "@server/queues/tasks/DocumentImportTask";
import FileStorage from "@server/storage/files";
import {
  buildShare,
  buildCollection,
  buildUser,
  buildDocument,
  buildDraftDocument,
  buildViewer,
  buildTeam,
  buildGroup,
  buildAdmin,
  buildTemplate,
} from "@server/test/factories";
import { getTestServer, withAPIContext } from "@server/test/support";

const server = getTestServer();

beforeEach(async () => {
  await buildDocument();
});

type PermissionManagementSubject = {
  actor: User;
  document: Document;
  member: User;
  group: Group;
};

async function expectCanManageDocumentPermissions({
  actor,
  document,
  member,
  group,
}: PermissionManagementSubject) {
  const addUser = await server.post("/api/documents.add_user", actor, {
    body: {
      id: document.id,
      userId: member.id,
    },
  });
  expect(addUser.status).toEqual(200);

  const removeUser = await server.post("/api/documents.remove_user", actor, {
    body: {
      id: document.id,
      userId: member.id,
    },
  });
  expect(removeUser.status).toEqual(200);

  const addGroup = await server.post("/api/documents.add_group", actor, {
    body: {
      id: document.id,
      groupId: group.id,
    },
  });
  expect(addGroup.status).toEqual(200);

  const removeGroup = await server.post("/api/documents.remove_group", actor, {
    body: {
      id: document.id,
      groupId: group.id,
    },
  });
  expect(removeGroup.status).toEqual(200);
}

async function expectCannotManageDocumentPermissions({
  actor,
  document,
  member,
  group,
}: PermissionManagementSubject) {
  await UserMembership.create({
    userId: member.id,
    documentId: document.id,
    permission: DocumentPermission.Read,
    createdById: actor.id,
  });
  await GroupMembership.create({
    groupId: group.id,
    documentId: document.id,
    permission: DocumentPermission.Read,
    createdById: actor.id,
  });

  const addUser = await server.post("/api/documents.add_user", actor, {
    body: {
      id: document.id,
      userId: member.id,
      permission: DocumentPermission.ReadWrite,
    },
  });
  expect(addUser.status).toEqual(403);

  const removeUser = await server.post("/api/documents.remove_user", actor, {
    body: {
      id: document.id,
      userId: member.id,
    },
  });
  expect(removeUser.status).toEqual(403);

  const addGroup = await server.post("/api/documents.add_group", actor, {
    body: {
      id: document.id,
      groupId: group.id,
      permission: DocumentPermission.ReadWrite,
    },
  });
  expect(addGroup.status).toEqual(403);

  const removeGroup = await server.post("/api/documents.remove_group", actor, {
    body: {
      id: document.id,
      groupId: group.id,
    },
  });
  expect(removeGroup.status).toEqual(403);
}

describe("#documents.info", () => {
  it("should fail if both id and shareId are absent", async () => {
    const res = await server.post("/api/documents.info", {
      body: {},
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("one of id or shareId is required");
  });

  it("should return published document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
  });

  it("should return published document for urlId", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.urlId,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
  });

  it("should return archived document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
  });

  it("should not return published document in collection not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      permission: null,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(403);
    expect(body.error).toEqual("authorization_error");
  });

  it("should return drafts", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
  });

  it("should return document from shareId without token", async () => {
    const user = await buildUser();
    const document = await buildDocument({ userId: user.id });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.info", {
      body: {
        shareId: share.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.createdBy).toEqual(undefined);
    expect(body.data.updatedBy).toEqual(undefined);
  });

  it("should not return document of a deleted collection, when the user was absent in the collection", async () => {
    const user = await buildUser();
    const user2 = await buildUser({
      teamId: user.teamId,
    });
    const collection = await buildCollection({
      permission: null,
      teamId: user.teamId,
      createdById: user.id,
    });
    const doc = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      userId: user.id,
    });
    await server.post("/api/collections.delete", user, {
      body: {
        id: collection.id,
      },
    });
    const res = await server.post("/api/documents.info", user2, {
      body: {
        id: doc.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should return document of a deleted collection, when the user was present in the collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      permission: null,
      teamId: user.teamId,
      createdById: user.id,
    });
    const doc = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      userId: user.id,
    });
    await server.post("/api/collections.delete", user, {
      body: {
        id: collection.id,
      },
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: doc.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(doc.id);
  });
  describe("apiVersion=2", () => {
    it("should return document associated with shareId", async () => {
      const user = await buildUser();
      const document = await buildDocument({
        userId: user.id,
        teamId: user.teamId,
      });
      const share = await buildShare({
        documentId: document.id,
        teamId: document.teamId,
        userId: user.id,
        includeChildDocuments: true,
      });
      const res = await server.post("/api/documents.info", {
        body: {
          shareId: share.id,
          id: document.id,
          apiVersion: 2,
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.document.id).toEqual(document.id);
      expect(body.data.document.createdBy).toEqual(undefined);
      expect(body.data.document.updatedBy).toEqual(undefined);
    });

    it("should return document available in shareId", async () => {
      const user = await buildUser();
      const document = await buildDocument({
        userId: user.id,
        teamId: user.teamId,
      });
      const childDocument = await buildDocument({
        parentDocumentId: document.id,
        collectionId: document.collectionId,
        userId: user.id,
        teamId: user.teamId,
      });
      const share = await buildShare({
        documentId: document.id,
        teamId: document.teamId,
        userId: user.id,
        includeChildDocuments: true,
      });
      const res = await server.post("/api/documents.info", {
        body: {
          shareId: share.id,
          id: childDocument.id,
          apiVersion: 2,
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.document.id).toEqual(childDocument.id);
      expect(body.data.document.createdBy).toEqual(undefined);
      expect(body.data.document.updatedBy).toEqual(undefined);
    });

    it("should throw error when requested document is not associated with shareId", async () => {
      const user = await buildUser();
      const document = await buildDocument({
        userId: user.id,
        teamId: user.teamId,
      });
      const anotherDocument = await buildDocument({
        userId: user.id,
        teamId: user.teamId,
      });
      const share = await buildShare({
        documentId: document.id,
        teamId: document.teamId,
        userId: user.id,
        includeChildDocuments: true,
      });
      const res = await server.post("/api/documents.info", {
        body: {
          shareId: share.id,
          id: anotherDocument.id,
          apiVersion: 2,
        },
      });

      expect(res.status).toEqual(403);
    });

    it("should not return document from shareId if sharing is disabled for team", async () => {
      const team = await buildTeam({ sharing: false });
      const user = await buildUser({ teamId: team.id });
      const collection = await buildCollection({
        userId: user.id,
        teamId: team.id,
      });
      const document = await buildDocument({
        userId: user.id,
        collectionId: collection.id,
        teamId: team.id,
      });
      const share = await buildShare({
        documentId: document.id,
        teamId: document.teamId,
        userId: user.id,
      });
      const res = await server.post("/api/documents.info", {
        body: {
          shareId: share.id,
          apiVersion: 2,
        },
      });
      expect(res.status).toEqual(403);
    });
  });

  it("should not return document from shareId if sharing is disabled for collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      sharing: false,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const share = await buildShare({
      documentId: document.id,
      teamId: user.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.info", {
      body: {
        shareId: share.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should not return document from revoked shareId", async () => {
    const user = await buildUser();
    const document = await buildDocument({ userId: user.id });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    await share.revoke(createContext({ user }));
    const res = await server.post("/api/documents.info", {
      body: {
        shareId: share.id,
      },
    });
    expect(res.status).toEqual(404);
  });

  it("should not return document from archived shareId", async () => {
    const user = await buildUser();
    const document = await buildDocument({ userId: user.id });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.info", {
      body: {
        shareId: share.id,
      },
    });
    expect(res.status).toEqual(404);
  });

  it("should return document from shareId with token", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        shareId: share.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.createdBy.id).toEqual(user.id);
    expect(body.data.updatedBy.id).toEqual(user.id);
    expect(body.policies[0].abilities.update).toBeTruthy();
  });

  it("should return draft document from shareId with token", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        shareId: share.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.createdBy.id).toEqual(user.id);
    expect(body.data.updatedBy.id).toEqual(user.id);
  });

  it("should return document from shareId in collection not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      permission: null,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const share = await buildShare({
      documentId: document.id,
      teamId: document.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.info", user, {
      body: {
        shareId: share.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
  });

  it("should not error if document doesn't exist", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: "9bcbf864-1090-4eb6-ba05-4da0c3a5c58e",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(404);
    expect(body.error).toEqual("not_found");
  });

  it("should require authorization without token", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.info", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should require authorization with incorrect token", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const res = await server.post("/api/documents.info", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should require a valid shareId", async () => {
    const res = await server.post("/api/documents.info", {
      body: {
        shareId: "share_id",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("shareId: Invalid input");
  });
});

describe("#documents.export", () => {
  it("should return published document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toEqual(await DocumentHelper.toMarkdown(document));
  });

  it("should return document text with accept=text/markdown", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
      headers: {
        accept: "text/markdown",
      },
    });
    const body = await res.text();
    expect(body).toEqual(await DocumentHelper.toMarkdown(document));
  });

  it("should return archived document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toEqual(await DocumentHelper.toMarkdown(document));
  });

  it("should not return published document in collection not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      permission: null,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should return drafts", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toEqual(await DocumentHelper.toMarkdown(document));
  });

  it("should require authorization without token", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.export", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should require authorization with incorrect token", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const res = await server.post("/api/documents.export", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });
});

describe("#documents.list", () => {
  it("should fail for invalid userId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.list", user, {
      body: {
        userId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("userId: Invalid UUID");
  });

  it("should fail for invalid collectionId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.list", user, {
      body: {
        collectionId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("collectionId: Invalid UUID");
  });

  it("should fail for invalid parentDocumentId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.list", user, {
      body: {
        parentDocumentId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("parentDocumentId: Invalid UUID");
  });

  it("should fail for invalid backlinkDocumentId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.list", user, {
      body: {
        backlinkDocumentId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("backlinkDocumentId: Invalid UUID");
  });

  it("should return documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should allow filtering documents with no parent", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await buildDocument({
      title: "child document",
      text: "random text",
      parentDocumentId: document.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        parentDocumentId: null,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should not return draft documents", async () => {
    const user = await buildUser();
    await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should return draft documents when filtering with statusFilter", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
    expect(body.pagination.total).toEqual(1);
  });

  it("should return drafts shared directly with the user", async () => {
    const user = await buildUser();
    const author = await buildUser({ teamId: user.teamId });
    const document = await buildDraftDocument({
      userId: author.id,
      teamId: user.teamId,
    });
    await UserMembership.create({
      documentId: document.id,
      userId: user.id,
      createdById: author.id,
      permission: DocumentPermission.Read,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
    expect(body.pagination.total).toEqual(1);
  });

  it("should not return archived documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    document.archivedAt = new Date();
    await document.save();
    const res = await server.post("/api/documents.list", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should return only archived documents in a collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
    });
    const docs = await Promise.all([
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collection.id,
      }),
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collection.id,
      }),
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collection.id,
      }),
    ]);
    await withAPIContext(user, (ctx) => docs[0].archiveWithCtx(ctx));
    const res = await server.post("/api/documents.list", user, {
      body: {
        statusFilter: [StatusFilter.Archived],
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toEqual(docs[0].id);
  });

  it("should return archived documents across all collections user has access to", async () => {
    const user = await buildUser();
    const collections = await Promise.all([
      buildCollection({
        teamId: user.teamId,
      }),
      buildCollection({
        teamId: user.teamId,
      }),
    ]);
    const docs = await Promise.all([
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collections[0].id,
      }),
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collections[1].id,
      }),
      buildDocument({
        userId: user.id,
        teamId: user.teamId,
        collectionId: collections[1].id,
      }),
    ]);
    await Promise.all([
      withAPIContext(user, (ctx) => docs[0].archiveWithCtx(ctx)),
      withAPIContext(user, (ctx) => docs[1].archiveWithCtx(ctx)),
    ]);
    const res = await server.post("/api/documents.list", user, {
      body: {
        statusFilter: [StatusFilter.Archived],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(2);
    const docIds = body.data.map((doc: { id: string }) => doc.id);
    expect(docIds).toContain(docs[0].id);
    expect(docIds).toContain(docs[1].id);
    expect(docIds).not.toContain(docs[2].id);
  });

  it("should not return documents in private collections not a member of", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      permission: null,
    });
    await buildDocument({
      collectionId: collection.id,
      teamId: team.id,
    });

    const res = await server.post("/api/documents.list", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should allow changing sort direction", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const anotherDoc = await buildDocument({
      title: "another document",
      text: "random text",
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        direction: "ASC",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data[0].id).toEqual(document.id);
    expect(body.data[1].id).toEqual(anotherDoc.id);
  });

  it("should allow sorting by collection index", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const anotherDoc = await buildDocument({
      title: "another document",
      text: "random text",
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await collection.reload();
    await collection.addDocumentToStructure(anotherDoc, 0);
    const res = await server.post("/api/documents.list", user, {
      body: {
        collectionId: collection.id,
        sort: "index",
        direction: "ASC",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data[0].id).toEqual(anotherDoc.id);
    expect(body.data[1].id).toEqual(document.id);
  });

  it("should allow pagination with collection index sort", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });

    // Create 25 documents for pagination testing
    // Note: buildDocument adds each doc to position 0, so they'll be in reverse order
    const documents = [];
    for (let i = 0; i < 25; i++) {
      const doc = await buildDocument({
        title: `document ${i}`,
        userId: user.id,
        collectionId: collection.id,
        teamId: user.teamId,
      });
      documents.push(doc);
    }

    // Documents are added at position 0, so the order in documentStructure is reversed
    // documents[24] is first, documents[0] is last
    const expectedOrder = documents.slice().reverse();

    // First page (offset=0, limit=10)
    const res1 = await server.post("/api/documents.list", user, {
      body: {
        collectionId: collection.id,
        sort: "index",
        direction: "ASC",
        offset: 0,
        limit: 10,
      },
    });
    const body1 = await res1.json();
    expect(res1.status).toEqual(200);
    expect(body1.data).toHaveLength(10);
    expect(body1.data[0].id).toEqual(expectedOrder[0].id);
    expect(body1.data[9].id).toEqual(expectedOrder[9].id);

    // Second page (offset=10, limit=10) - this tests the bug fix
    const res2 = await server.post("/api/documents.list", user, {
      body: {
        collectionId: collection.id,
        sort: "index",
        direction: "ASC",
        offset: 10,
        limit: 10,
      },
    });
    const body2 = await res2.json();
    expect(res2.status).toEqual(200);
    expect(body2.data).toHaveLength(10);
    expect(body2.data[0].id).toEqual(expectedOrder[10].id);
    expect(body2.data[9].id).toEqual(expectedOrder[19].id);

    // Third page (offset=20, limit=10)
    const res3 = await server.post("/api/documents.list", user, {
      body: {
        collectionId: collection.id,
        sort: "index",
        direction: "ASC",
        offset: 20,
        limit: 10,
      },
    });
    const body3 = await res3.json();
    expect(res3.status).toEqual(200);
    expect(body3.data).toHaveLength(5);
    expect(body3.data[0].id).toEqual(expectedOrder[20].id);
    expect(body3.data[4].id).toEqual(expectedOrder[24].id);
  });

  it("should allow filtering by collection", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        collectionId: document.collectionId,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
  });

  it("should allow filtering to private collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      permission: null,
    });
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    await UserMembership.update(
      {
        userId: user.id,
        permission: CollectionPermission.Read,
      },
      {
        where: {
          createdById: user.id,
          collectionId: collection.id,
        },
      }
    );
    const res = await server.post("/api/documents.list", user, {
      body: {
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
  });

  it("should return backlinks", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const anotherDoc = await buildDocument({
      title: "another document",
      text: "random text",
      userId: user.id,
      teamId: user.teamId,
    });
    await Relationship.create({
      reverseDocumentId: anotherDoc.id,
      type: RelationshipType.Backlink,
      documentId: document.id,
      userId: user.id,
    });
    const res = await server.post("/api/documents.list", user, {
      body: {
        backlinkDocumentId: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(anotherDoc.id);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.list");
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });
});

describe("#documents.drafts", () => {
  it("should fail for invalid collectionId", async () => {
    const user = await buildUser();
    await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.drafts", user, {
      body: {
        collectionId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("collectionId: Invalid UUID");
  });

  it("should fail for invalid dateFilter", async () => {
    const user = await buildUser();
    await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.drafts", user, {
      body: {
        dateFilter: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("dateFilter: Invalid input");
  });

  it("should return unpublished documents", async () => {
    const user = await buildUser();
    await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.drafts", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
  });

  it("should return drafts, including ones without collectionIds", async () => {
    const drafts = [];
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    drafts.push(document);
    const draftDocument = await buildDraftDocument({
      title: "draft title",
      text: "draft text",
      createdById: user.id,
      teamId: user.teamId,
    });
    drafts.push(draftDocument);

    const res = await server.post("/api/documents.drafts", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(drafts.length);
  });

  it("should not return drafts in private collections not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      permission: null,
    });
    await buildDraftDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.drafts", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });
});

describe("#documents.search_titles", () => {
  it("should include individually shared drafts with a user in search results", async () => {
    const user = await buildUser();
    // create a private collection
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
      permission: null,
    });
    // create a draft in collection
    const document = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      createdById: user.id,
      title: "Some title",
    });
    document.publishedAt = null;
    await document.save();
    const member = await buildUser({
      teamId: user.teamId,
    });
    // add member to the document
    await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    const res = await server.post("/api/documents.search_titles", member, {
      body: {
        query: "title",
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toEqual(document.id);
    expect(res.status).toEqual(200);
  });

  it("should include individually shared docs with a user in search results", async () => {
    const user = await buildUser();
    // create a private collection
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
      permission: null,
    });
    // create document in that private collection
    const document = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      createdById: user.id,
      title: "Some title",
    });
    const member = await buildUser({
      teamId: user.teamId,
    });
    // add member to the document
    await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    const res = await server.post("/api/documents.search_titles", member, {
      body: {
        query: "title",
      },
    });
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toEqual(document.id);
    expect(res.status).toEqual(200);
  });

  it("should fail without query", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.search_titles", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "query: Invalid input: expected string, received undefined"
    );
  });

  it("should return case insensitive results for partial query", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should allow filtering of results by date", async () => {
    const user = await buildUser();
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      createdAt: subDays(new Date(), 365),
      updatedAt: subDays(new Date(), 365),
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        dateFilter: "day",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should allow filtering of results by custom date range", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      createdAt: new Date("2025-04-15T12:00:00.000Z"),
      updatedAt: new Date("2025-04-15T12:00:00.000Z"),
    });
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      createdAt: new Date("2025-07-01T12:00:00.000Z"),
      updatedAt: new Date("2025-07-01T12:00:00.000Z"),
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        dateFrom: "2025-03-01T00:00:00.000Z",
        dateTo: "2025-06-01T00:00:00.000Z",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should allow filtering to include archived", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      archivedAt: new Date(),
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        statusFilter: [StatusFilter.Archived],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should allow filtering to include drafts", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should allow filtering to include a user", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        userId: user.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
  });

  it("should not include archived or deleted documents", async () => {
    const user = await buildUser();
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      archivedAt: new Date(),
    });
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Super secret",
      deletedAt: new Date(),
    });
    const res = await server.post("/api/documents.search_titles", user, {
      body: {
        query: "SECRET",
        statusFilter: [StatusFilter.Published, StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.search_titles");
    expect(res.status).toEqual(401);
  });
});

describe("#documents.search", () => {
  it("should return results", async () => {
    const user = await buildUser();
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "Much test support",
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "much",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.title).toEqual("Much test support");
  });

  it("should return results using shareId", async () => {
    const subdomain = faker.internet.domainWord();
    const team = await buildTeam({ subdomain });
    const findableDocument = await buildDocument({
      title: "search term",
      text: "random text",
      teamId: team.id,
    });

    await buildDocument({
      title: "search term",
      text: "should not be found",
      userId: findableDocument.createdById,
      teamId: team.id,
    });

    const share = await buildShare({
      includeChildDocuments: true,
      documentId: findableDocument.id,
      teamId: team.id,
      urlId: "abc123",
    });

    const res = await server.post("/api/documents.search", {
      body: {
        query: "search term",
        shareId: "abc123",
      },
      headers: {
        host: `${subdomain}.outline.dev`,
      },
    });

    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(share.documentId);
  });

  it("should not return drafts using shareId", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
      title: "test",
    });
    const share = await buildShare({
      documentId: document.id,
      includeChildDocuments: true,
      teamId: user.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        shareId: share.id,
        statusFilter: [StatusFilter.Draft],
        query: "test",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not allow search if child documents are not included", async () => {
    const findableDocument = await buildDocument({
      title: "search term",
      text: "random text",
    });

    const share = await buildShare({
      includeChildDocuments: false,
      document: findableDocument,
    });

    const res = await server.post("/api/documents.search", {
      body: {
        query: "search term",
        shareId: share.id,
      },
    });

    expect(res.status).toEqual(400);
  });

  it("should return results in ranked order", async () => {
    const user = await buildUser();
    await buildDocument({
      title: "search term",
      text: "random text",
      userId: user.id,
      teamId: user.teamId,
    });
    const renamedDoc = await buildDocument({
      title: "search term",
      text: "random text",
      userId: user.id,
      teamId: user.teamId,
    });
    renamedDoc.title = "change";
    await renamedDoc.save();
    await buildDocument({
      title: "random text",
      text: "search term",
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(3);

    // Results should be ordered by descending search ranking
    const rankings = body.data.map(
      (result: { ranking: number }) => result.ranking
    );
    expect(rankings[0]).toBeGreaterThanOrEqual(rankings[1]);
    expect(rankings[1]).toBeGreaterThanOrEqual(rankings[2]);
  });

  describe("search operators", () => {
    it("negative search operator", async () => {
      const user = await buildUser();
      await buildDocument({
        title: "search term",
        text: "random text",
        userId: user.id,
        teamId: user.teamId,
      });
      const firstResult = await buildDocument({
        title: "title text",
        text: "search term",
        userId: user.id,
        teamId: user.teamId,
      });
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: `search -random`,
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.length).toEqual(1);
      expect(body.data[0].document.id).toEqual(firstResult.id);
    });

    it("quoted search operator", async () => {
      const user = await buildUser();
      await buildDocument({
        title: "document one",
        text: "term search",
        userId: user.id,
        teamId: user.teamId,
      });
      const firstResult = await buildDocument({
        title: "search term",
        text: "content",
        userId: user.id,
        teamId: user.teamId,
      });
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: `"search term"`,
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.length).toEqual(1);
      expect(body.data[0].document.id).toEqual(firstResult.id);
    });
  });

  it("should not return draft documents", async () => {
    const user = await buildUser();
    await buildDocument({
      title: "search term",
      text: "search term",
      publishedAt: null,
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        statusFilter: [StatusFilter.Published, StatusFilter.Archived],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not error when search term is very long", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.search", user, {
      body: {
        query:
          "much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much much longer search term",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should return draft documents created by user if chosen", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      publishedAt: null,
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(document.id);
  });

  it("should return drafts without collection too", async () => {
    const user = await buildUser();
    await buildDraftDocument({
      title: "some title",
      text: "some text",
      createdById: user.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        statusFilter: [StatusFilter.Draft],
        query: "text",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
  });

  it("should not return draft documents created by other users", async () => {
    const user = await buildUser();
    await buildDocument({
      title: "search term",
      text: "search term",
      publishedAt: null,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not return archived documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        statusFilter: [StatusFilter.Published, StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should return archived documents if chosen", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        statusFilter: [StatusFilter.Archived],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(document.id);
  });

  it("should return documents for a specific user", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
      userId: user.id,
    });
    // This one will be filtered out
    await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        userId: user.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(document.id);
  });

  it("should return documents for a specific private collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      permission: null,
    });

    await UserMembership.create({
      createdById: user.id,
      collectionId: collection.id,
      userId: user.id,
      permission: CollectionPermission.Read,
    });
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(document.id);
  });

  it("should return documents for a specific collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection();
    const document = await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
    });
    // This one will be filtered out
    await buildDocument({
      title: "search term",
      text: "search term",
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        collectionId: document.collectionId,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].document.id).toEqual(document.id);
  });

  it("should not return documents in private collections not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      permission: null,
    });
    await buildDocument({
      title: "search term",
      text: "search term",
      publishedAt: null,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not allow unknown dateFilter values", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.search", user, {
      body: {
        query: "search term",
        dateFilter: "DROP TABLE students;",
      },
    });
    expect(res.status).toEqual(400);
  });

  describe("custom date range", () => {
    const buildDocumentsAt = async (user: User, dates: string[]) =>
      Promise.all(
        dates.map((date) =>
          buildDocument({
            userId: user.id,
            teamId: user.teamId,
            title: `range test ${date}`,
            createdAt: new Date(date),
            updatedAt: new Date(date),
          })
        )
      );

    const titlesOf = (body: { data: { document: { title: string } }[] }) =>
      body.data.map((result) => result.document.title).sort();

    it("should include documents updated within the range", async () => {
      const user = await buildUser();
      await buildDocumentsAt(user, [
        "2025-02-28T23:59:59.999Z",
        "2025-03-01T00:00:00.000Z",
        "2025-04-15T12:00:00.000Z",
        "2025-06-01T00:00:00.000Z",
      ]);
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFrom: "2025-03-01T00:00:00.000Z",
          dateTo: "2025-06-01T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(titlesOf(body)).toEqual([
        "range test 2025-03-01T00:00:00.000Z",
        "range test 2025-04-15T12:00:00.000Z",
      ]);
    });

    it("should include documents when the range is a single day", async () => {
      const user = await buildUser();
      await buildDocumentsAt(user, [
        "2025-04-14T23:59:59.999Z",
        "2025-04-15T12:00:00.000Z",
        "2025-04-16T00:00:00.000Z",
      ]);
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFrom: "2025-04-15T00:00:00.000Z",
          dateTo: "2025-04-16T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(titlesOf(body)).toEqual(["range test 2025-04-15T12:00:00.000Z"]);
    });

    it("should allow only a start date", async () => {
      const user = await buildUser();
      await buildDocumentsAt(user, [
        "2024-01-01T00:00:00.000Z",
        "2025-03-01T00:00:00.000Z",
      ]);
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFrom: "2025-01-01T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(titlesOf(body)).toEqual(["range test 2025-03-01T00:00:00.000Z"]);
    });

    it("should allow only an end date", async () => {
      const user = await buildUser();
      await buildDocumentsAt(user, [
        "2024-01-01T00:00:00.000Z",
        "2025-03-01T00:00:00.000Z",
      ]);
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateTo: "2025-01-01T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(titlesOf(body)).toEqual(["range test 2024-01-01T00:00:00.000Z"]);
    });

    it("should fail when dateFrom is after dateTo", async () => {
      const user = await buildUser();
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFrom: "2025-06-01T00:00:00.000Z",
          dateTo: "2025-03-01T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(400);
      expect(body.message).toContain("dateFrom must be before dateTo");
    });

    it("should fail for an invalid date", async () => {
      const user = await buildUser();
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFrom: "not a date",
        },
      });
      expect(res.status).toEqual(400);
    });

    it("should fail when combined with dateFilter", async () => {
      const user = await buildUser();
      const res = await server.post("/api/documents.search", user, {
        body: {
          query: "range test",
          dateFilter: "week",
          dateFrom: "2025-03-01T00:00:00.000Z",
        },
      });
      const body = await res.json();
      expect(res.status).toEqual(400);
      expect(body.message).toContain(
        "dateFilter cannot be combined with dateFrom or dateTo"
      );
    });
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.search", {
      body: {
        query: "search term",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });

  it("should save search term, hits and source", async () => {
    const user = await buildUser();
    await server.post("/api/documents.search", user, {
      body: {
        query: "my term",
      },
    });

    const searchQuery = await SearchQuery.findAll({
      where: {
        teamId: user.teamId,
        query: "my term",
      },
    });
    expect(searchQuery.length).toBe(1);
    expect(searchQuery[0].results).toBe(0);
    expect(searchQuery[0].source).toBe("app");
    expect(Number.isInteger(searchQuery[0].duration)).toBe(true);
    expect(searchQuery[0].duration).toBeGreaterThanOrEqual(0);
  });

  it("should include individually shared docs with a user in search results", async () => {
    const user = await buildUser();
    // create a private collection
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
      permission: null,
    });
    // create document in that private collection
    const document = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      createdById: user.id,
      title: "Some title",
    });
    const member = await buildUser({
      teamId: user.teamId,
    });
    // add member to the document
    await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    const res = await server.post("/api/documents.search", member, {
      body: {
        query: "title",
      },
    });
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].document.id).toEqual(document.id);
    expect(res.status).toEqual(200);
  });

  it("should include individually shared drafts with a user in search results", async () => {
    const user = await buildUser();
    // create a private collection
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
      permission: null,
    });
    // create a draft in collection
    const document = await buildDocument({
      collectionId: collection.id,
      teamId: user.teamId,
      createdById: user.id,
      title: "Some title",
    });
    document.publishedAt = null;
    await document.save();
    const member = await buildUser({
      teamId: user.teamId,
    });
    // add member to the document
    await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    const res = await server.post("/api/documents.search", member, {
      body: {
        query: "title",
        statusFilter: [StatusFilter.Draft],
      },
    });
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].document.id).toEqual(document.id);
    expect(res.status).toEqual(200);
  });

  it("should not return documents from other collections when filtering by specific collection without search term", async () => {
    const user = await buildUser();
    const collection1 = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const collection2 = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const docsInCollection1 = await Promise.all([
      buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection1.id,
        title: "document 1 in collection 1",
      }),
      buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection1.id,
        title: "document 2 in collection 1",
      }),
    ]);
    await Promise.all([
      buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection2.id,
        title: "document 1 in collection 2",
      }),
      buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection2.id,
        title: "document 2 in collection 2",
      }),
    ]);
    const res = await server.post("/api/documents.search", user, {
      body: {
        collectionId: collection1.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(2);
    const returnedIds = body.data
      .map((d: { document: { id: string } }) => d.document.id)
      .sort();
    const expectedIds = docsInCollection1.map((d) => d.id).sort();
    expect(returnedIds).toEqual(expectedIds);
  });
});

describe("#documents.templatize", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.templatize", user);
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.message).toBe("id: Must be a valid UUID or slug");
  });
  it("should require publish", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.message).toBe(
      "publish: Invalid input: expected boolean, received undefined"
    );
  });
  it("should create a published non-workspace template", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.publishedAt).toBeTruthy();
    expect(body.data.collectionId).toEqual(collection.id);
  });
  it("should create a published workspace template", async () => {
    const admin = await buildAdmin();
    const collection = await buildCollection({
      createdById: admin.id,
      teamId: admin.teamId,
    });
    const document = await buildDocument({
      userId: admin.id,
      teamId: admin.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", admin, {
      body: {
        id: document.id,
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.publishedAt).toBeTruthy();
    expect(body.data.collectionId).toBeNull();
  });
  it("should use the provided title and description", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      title: "Q3 planning",
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        publish: true,
        title: "Quarterly planning",
        description: "Plan goals for the next quarter",
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.title).toEqual("Quarterly planning");
    expect(body.data.description).toEqual("Plan goals for the next quarter");
    expect(body.data.isBuiltIn).toEqual(false);

    // the original document is unchanged
    await document.reload();
    expect(document.title).toEqual("Q3 planning");
    expect(document.template).toEqual(false);
  });
  it("should default the title to the document title", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      title: "Onboarding checklist",
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        publish: true,
        title: "  ",
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.title).toEqual("Onboarding checklist");
    expect(body.data.description).toBeNull();
  });
  it("should create a draft non-workspace template", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        publish: false,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.collectionId).toEqual(collection.id);
  });
  it("should create a draft workspace template", async () => {
    const admin = await buildAdmin();
    const collection = await buildCollection({
      createdById: admin.id,
      teamId: admin.teamId,
    });
    const document = await buildDocument({
      userId: admin.id,
      teamId: admin.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", admin, {
      body: {
        id: document.id,
        publish: false,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.collectionId).toBeNull();
  });
  it("should create a template in a different collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const anotherCollection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: anotherCollection.id,
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.publishedAt).toBeTruthy();
    expect(body.data.collectionId).toEqual(anotherCollection.id);
  });
  it("should not allow non-admin to create workspace template", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        publish: true,
      },
    });
    expect(res.status).toBe(403);
  });
  it("should not allow editor without collection admin to templatize", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      permission: null,
    });

    // Downgrade user from Admin (default for creator) to ReadWrite
    await UserMembership.update(
      { permission: CollectionPermission.ReadWrite },
      { where: { userId: user.id, collectionId: collection.id } }
    );

    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.templatize", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        publish: true,
      },
    });
    expect(res.status).toBe(403);
  });
});

describe("#documents.archived", () => {
  it("should return archived documents in a given collection", async () => {
    const user = await buildUser();
    const [firstCollection, secondCollection] = await Promise.all([
      buildCollection({ teamId: user.teamId }),
      buildCollection({ teamId: user.teamId }),
    ]);

    const [documentInFirstCollection, documentInSecondCollection] =
      await Promise.all([
        buildDocument({
          userId: user.id,
          teamId: user.teamId,
          collectionId: firstCollection.id,
        }),
        buildDocument({
          userId: user.id,
          teamId: user.teamId,
          collectionId: secondCollection.id,
        }),
      ]);

    await Promise.all([
      withAPIContext(user, (ctx) =>
        documentInFirstCollection.archiveWithCtx(ctx)
      ),
      withAPIContext(user, (ctx) =>
        documentInSecondCollection.archiveWithCtx(ctx)
      ),
    ]);

    const res = await server.post("/api/documents.archived", user, {
      body: {
        collectionId: firstCollection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(1);
    expect(body.data[0].id).toEqual(documentInFirstCollection.id);
    expect(body.data[0].archivedAt).toBeTruthy();
  });

  it("should return archived documents in all user collections", async () => {
    const user = await buildUser();
    const [firstCollection, secondCollection] = await Promise.all([
      buildCollection({ teamId: user.teamId }),
      buildCollection({ teamId: user.teamId }),
    ]);

    const [documentInFirstCollection, documentInSecondCollection] =
      await Promise.all([
        buildDocument({
          userId: user.id,
          teamId: user.teamId,
          collectionId: firstCollection.id,
        }),
        buildDocument({
          userId: user.id,
          teamId: user.teamId,
          collectionId: secondCollection.id,
        }),
      ]);

    await Promise.all([
      withAPIContext(user, (ctx) =>
        documentInFirstCollection.archiveWithCtx(ctx)
      ),
      withAPIContext(user, (ctx) =>
        documentInSecondCollection.archiveWithCtx(ctx)
      ),
    ]);

    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(2);
  });

  it("should return archived documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
  });

  it("should not return deleted documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not return documents in private collections not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      permission: null,
    });
    const document = await buildDocument({
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should require member", async () => {
    const viewer = await buildViewer();
    const res = await server.post("/api/documents.archived", viewer);
    expect(res.status).toEqual(403);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.archived");
    expect(res.status).toEqual(401);
  });

  it("should include the full ancestor chain for a nested document, without a further request", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const grandparent = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      title: "Engineering",
    });
    const parent = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      parentDocumentId: grandparent.id,
      title: "Backend",
    });
    const child = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      parentDocumentId: parent.id,
      title: "Auth",
    });
    await withAPIContext(user, (ctx) => child.archiveWithCtx(ctx));

    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);

    const presented = body.data.find(
      (doc: { id: string }) => doc.id === child.id
    );
    expect(presented.ancestorDocuments).toEqual([
      { id: grandparent.id, title: "Engineering" },
      { id: parent.id, title: "Backend" },
    ]);
  });

  it("should keep an archived parent document in the ancestor chain", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const parent = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      title: "Backend",
    });
    const child = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      parentDocumentId: parent.id,
      title: "Auth",
    });

    // Archiving the parent cascades to the child, so both end up archived.
    await withAPIContext(user, (ctx) => parent.archiveWithCtx(ctx));

    const res = await server.post("/api/documents.archived", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).toHaveLength(2);

    const presented = body.data.find(
      (doc: { id: string }) => doc.id === child.id
    );
    expect(presented.ancestorDocuments).toEqual([
      { id: parent.id, title: "Backend" },
    ]);
  });
});

describe("#documents.deleted", () => {
  it("should return deleted documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    const res = await server.post("/api/documents.deleted", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.policies[0].abilities.delete).toEqual(false);
    expect(body.policies[0].abilities.restore).toBeTruthy();
    expect(body.policies[0].abilities.permanentDelete).toEqual(false);
  });

  it("should return deleted documents, including users drafts without collection", async () => {
    const user = await buildUser();
    const user2 = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const draftDocument = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: null,
    });
    const otherUserDraft = await buildDraftDocument({
      userId: user2.id,
      teamId: user.teamId,
      collectionId: null,
    });
    await Promise.all([
      withAPIContext(user, (ctx) => document.destroyWithCtx(ctx)),
      withAPIContext(user, (ctx) => draftDocument.destroyWithCtx(ctx)),
      withAPIContext(user2, (ctx) => otherUserDraft.destroyWithCtx(ctx)),
    ]);
    const res = await server.post("/api/documents.deleted", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(2);
    expect(body.policies[0].abilities.delete).toEqual(false);
    expect(body.policies[0].abilities.restore).toBeTruthy();
    expect(body.policies[0].abilities.permanentDelete).toEqual(false);
  });

  it("should return deleted documents with permanent delete abilities for admin users", async () => {
    const admin = await buildAdmin();
    const document = await buildDocument({
      userId: admin.id,
      teamId: admin.teamId,
    });
    await withAPIContext(admin, (ctx) => document.destroyWithCtx(ctx));
    const res = await server.post("/api/documents.deleted", admin);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.policies[0].abilities.delete).toEqual(false);
    expect(body.policies[0].abilities.restore).toBeTruthy();
    expect(body.policies[0].abilities.permanentDelete).toBeTruthy();
  });

  it("should not return documents in private collections not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      permission: null,
    });
    const document = await buildDocument({
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    const res = await server.post("/api/documents.deleted", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should require member", async () => {
    const viewer = await buildViewer();
    const res = await server.post("/api/documents.deleted", viewer);
    expect(res.status).toEqual(403);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.deleted");
    expect(res.status).toEqual(401);
  });
});

describe("#documents.viewed", () => {
  it("should return empty result if no views", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.viewed", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should return recently viewed documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await View.incrementOrCreate(createContext({ user }), {
      documentId: document.id,
      userId: user.id,
    });
    const res = await server.post("/api/documents.viewed", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(1);
    expect(body.data[0].id).toEqual(document.id);
    expect(body.policies[0].abilities.update).toBeTruthy();
  });

  it("should not return recently viewed but deleted documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await View.incrementOrCreate(createContext({ user }), {
      documentId: document.id,
      userId: user.id,
    });
    await document.destroy();
    const res = await server.post("/api/documents.viewed", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should not return recently viewed documents in collection not a member of", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      permission: null,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    await View.incrementOrCreate(createContext({ user }), {
      documentId: document.id,
      userId: user.id,
    });
    await UserMembership.destroy({
      where: {
        userId: user.id,
        collectionId: collection.id,
      },
    });
    const res = await server.post("/api/documents.viewed", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.length).toEqual(0);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.viewed");
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });
});

describe("#documents.move", () => {
  it("should fail if attempting to nest doc within itself", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: document.collectionId,
        parentDocumentId: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "infinite loop detected, cannot nest a document inside itself"
    );
  });

  it("should fail if attempting to nest doc within a child of itself", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const childDocument = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: document.collectionId,
      parentDocumentId: document.id,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: document.collectionId,
        parentDocumentId: childDocument.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "infinite loop detected, cannot nest a document inside itself"
    );
  });

  it("should fail if attempting to nest doc within a draft", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const draft = await buildDraftDocument({
      userId: user.id,
      teamId: document.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        parentDocumentId: draft.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("Cannot move document inside a draft");
  });

  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.move", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should fail for invalid index", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        index: -1,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("index: Too small: expected number to be >=0");
  });

  it("should move doc to the top of collection as its first child", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        index: 0,
      },
    });
    expect(res.status).toEqual(200);
  });

  it("should move the document", async () => {
    const user = await buildUser();
    // const admin = await buildAdmin({ teamId: user.teamId });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.documents[0].collectionId).toEqual(collection.id);
    expect(body.policies[0].abilities.move).toBeTruthy();
  });

  it("should not allow moving the document to a collection the user cannot access", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const collection = await buildCollection();
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.move");
    expect(res.status).toEqual(401);
  });

  it("should require authorization", async () => {
    const team = await buildTeam();
    const collection = await buildCollection({
      teamId: team.id,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const user = await buildUser();
    const res = await server.post("/api/documents.move", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should allow reordering subdocuments with document-only admin access", async () => {
    const owner = await buildUser();
    const collection = await buildCollection({
      teamId: owner.teamId,
      userId: owner.id,
      permission: null,
    });
    const parent = await buildDocument({
      teamId: owner.teamId,
      userId: owner.id,
      collectionId: collection.id,
    });
    const childA = await buildDocument({
      teamId: owner.teamId,
      userId: owner.id,
      collectionId: collection.id,
      parentDocumentId: parent.id,
    });
    const childB = await buildDocument({
      teamId: owner.teamId,
      userId: owner.id,
      collectionId: collection.id,
      parentDocumentId: parent.id,
    });

    const user = await buildUser({ teamId: owner.teamId });
    await UserMembership.create({
      documentId: parent.id,
      userId: user.id,
      createdById: owner.id,
      permission: DocumentPermission.Admin,
    });

    const res = await server.post("/api/documents.move", user, {
      body: {
        id: childB.id,
        parentDocumentId: parent.id,
        index: 0,
      },
    });
    expect(res.status).toEqual(200);
    expect(childA).toBeTruthy();
  });
});

describe("#documents.restore", () => {
  it("should fail if attempting to restore document to an archived collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    const archiveRes = await server.post("/api/collections.archive", user, {
      body: {
        id: collection.id,
      },
    });

    expect(archiveRes.status).toEqual(200);

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
      },
    });

    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "Unable to restore, the collection may have been deleted or archived"
    );
  });

  it("should fail if attempting to restore to a collection for which the user does not have access", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    const archiveRes = await server.post("/api/collections.archive", user, {
      body: {
        id: collection.id,
      },
    });

    expect(archiveRes.status).toEqual(200);

    const anotherCollection = await buildCollection();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: anotherCollection.id,
      },
    });

    expect(res.status).toEqual(403);
  });

  it("should require id", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await document.destroy();
    const res = await server.post("/api/documents.restore", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should fail for invalid collectionId", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await document.destroy();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("collectionId: Invalid UUID");
  });

  it("should allow restore of trashed drafts of a collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await document.destroy();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.deletedAt).toEqual(null);
    expect(body.data.collectionId).toEqual(collection.id);
  });

  it("should allow restore of trashed drafts with collectionId", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: null,
    });
    await document.destroy();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.deletedAt).toEqual(null);
    expect(body.data.collectionId).toEqual(collection.id);
  });

  it("should not allow restore of another user's trashed draft", async () => {
    const user = await buildUser();
    const anotherUser = await buildUser({ teamId: user.teamId });
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDraftDocument({
      userId: anotherUser.id,
      teamId: user.teamId,
      collectionId: null,
    });
    await document.destroy();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });

    expect(res.status).toEqual(403);
  });

  it("should allow restore of trashed documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await document.destroy();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.deletedAt).toEqual(null);
  });

  it("should allow restore of trashed documents with collectionId", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    await document.destroy();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.deletedAt).toEqual(null);
    expect(body.data.collectionId).toEqual(collection.id);
  });

  it("should allow restore of documents from a deleted collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const anotherCollection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    await collection.destroy({ hooks: false });

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: anotherCollection.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.deletedAt).toEqual(null);
    expect(body.data.archivedAt).toEqual(null);
    expect(body.data.collectionId).toEqual(anotherCollection.id);
  });

  it("should not allow restore of documents to a deleted collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    await collection.destroy({ hooks: false });

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "Unable to restore, the collection may have been deleted or archived"
    );
  });

  it("should not allow restore of documents to an archived collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await document.destroy();
    collection.archivedAt = new Date();
    await collection.save();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "Unable to restore, the collection may have been deleted or archived"
    );
  });

  it("should not allow restore of trashed documents to collection user cannot access", async () => {
    const user = await buildUser();
    const collection = await buildCollection();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await document.destroy();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should allow restore of archived documents", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedAt).toEqual(null);
  });

  it("should restore archived when previous parent is archived", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const childDocument = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: document.collectionId,
      parentDocumentId: document.id,
    });
    await withAPIContext(user, (ctx) => childDocument.archiveWithCtx(ctx));
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: childDocument.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.parentDocumentId).toEqual(null);
    expect(body.data.archivedAt).toEqual(null);
    // Restore is unaffected by the archive list's ancestor path feature.
    expect(body.data.ancestorDocuments).toBeUndefined();
  });

  it("should restore the document to a previous version", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const revision = await Revision.createFromDocument(
      createContext({ user }),
      document
    );
    const previous = revision.content;
    const revisionId = revision.id;

    // update the document contents
    document.content = parser.parse("updated")?.toJSON();
    await document.save();

    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        revisionId,
      },
      headers: {
        "x-api-version": "3",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.data).toEqual(previous);
  });

  it("should not allow restoring a revision in another document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const anotherDoc = await buildDocument();
    const revision = await Revision.createFromDocument(
      createContext({ user }),
      anotherDoc
    );
    const revisionId = revision.id;
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        revisionId,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should not error if document doesn't exist", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: "76fe8ba4-4e6a-4a75-8a10-9bf57330b24c",
      },
    });
    expect(res.status).toEqual(404);
  });

  it("should require authentication", async () => {
    const res = await server.post("/api/documents.restore");
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });

  it("should require authorization", async () => {
    const admin = await buildAdmin();
    const document = await buildDocument({
      teamId: admin.teamId,
      userId: admin.id,
    });
    const revision = await Revision.createFromDocument(
      createContext({ user: admin }),
      document
    );
    const revisionId = revision.id;
    const user = await buildUser();
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
        revisionId,
      },
    });
    expect(res.status).toEqual(403);
  });
});

describe("#documents.import", () => {
  it("should require collectionId or parentDocumentId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.import", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual(
      "body: one of collectionId or parentDocumentId is required"
    );
  });

  it("should error if no file or attachmentId is passed", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.import", user, {
      body: {
        collectionId: collection.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("one of attachmentId or file is required");
  });

  it("should import a document from a direct file upload", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    vi.spyOn(FileStorage, "store").mockResolvedValue(
      undefined as unknown as string
    );
    vi.spyOn(DocumentImportTask.prototype, "schedule").mockResolvedValue({
      finished: vi.fn().mockResolvedValue({ documentId: document.id }),
    } as unknown as Awaited<ReturnType<DocumentImportTask["schedule"]>>);

    const content = await readFile(
      path.resolve(
        __dirname,
        "..",
        "..",
        "..",
        "test",
        "fixtures",
        "markdown.md"
      )
    );
    const form = new FormData();
    form.append("file", content, "markdown.md");
    form.append("token", user.getSessionToken());
    form.append("collectionId", collection.id);

    const res = await server.post("/api/documents.import", {
      headers: form.getHeaders(),
      body: form,
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);

    vi.restoreAllMocks();
  });

  it("should import a child document with parent document permission only", async () => {
    const team = await buildTeam();
    const author = await buildUser({ teamId: team.id });
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: author.id,
      teamId: team.id,
      permission: null,
    });
    const parentDocument = await buildDocument({
      userId: author.id,
      teamId: team.id,
      collectionId: collection.id,
    });
    await UserMembership.create({
      documentId: parentDocument.id,
      userId: user.id,
      createdById: author.id,
      permission: DocumentPermission.ReadWrite,
    });
    const childDocument = await buildDocument({
      userId: user.id,
      teamId: team.id,
      collectionId: collection.id,
      parentDocumentId: parentDocument.id,
    });

    vi.spyOn(FileStorage, "store").mockResolvedValue(
      undefined as unknown as string
    );
    vi.spyOn(DocumentImportTask.prototype, "schedule").mockResolvedValue({
      finished: vi.fn().mockResolvedValue({ documentId: childDocument.id }),
    } as unknown as Awaited<ReturnType<DocumentImportTask["schedule"]>>);

    const content = await readFile(
      path.resolve(
        __dirname,
        "..",
        "..",
        "..",
        "test",
        "fixtures",
        "markdown.md"
      )
    );
    const form = new FormData();
    form.append("file", content, "markdown.md");
    form.append("token", user.getSessionToken());
    form.append("collectionId", collection.id);
    form.append("parentDocumentId", parentDocument.id);

    const res = await server.post("/api/documents.import", {
      headers: form.getHeaders(),
      body: form,
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(childDocument.id);

    vi.restoreAllMocks();
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.import", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });
});

describe("#documents.create", () => {
  it("should replace template variables when a doc is created from a template", async () => {
    const user = await buildUser();
    const text = `This document was created by {author} on {date}`;
    const template = await buildTemplate({
      userId: user.id,
      teamId: user.teamId,
      title: "template title",
      text,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        templateId: template.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toEqual(
      TextHelper.replaceTemplateVariables(template.title, user)
    );
    expect(body.data.text).toEqual(
      TextHelper.replaceTemplateVariables(text, user)
    );
  });

  it("should create a document with empty title if no title is explicitly passed", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.create", user, {
      body: {
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toEqual("");
  });

  it("should use template title when doc is created using a template and title is not explicitly passed", async () => {
    const user = await buildUser();
    const template = await buildTemplate({
      userId: user.id,
      teamId: user.teamId,
      title: "template title",
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        templateId: template.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toEqual(template.title);
  });

  it("should override template title when doc title is explicitly passed", async () => {
    const user = await buildUser();
    const template = await buildTemplate({
      userId: user.id,
      teamId: user.teamId,
      title: "template title",
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        templateId: template.id,
        title: "doc title",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toEqual("doc title");
  });

  it("should override template text when doc text is explicitly passed", async () => {
    const user = await buildUser();
    const template = await buildTemplate({
      userId: user.id,
      teamId: user.teamId,
      text: "template text",
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        templateId: template.id,
        text: "doc text",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.text).toEqual("doc text");
  });

  it("should fail for invalid collectionId", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: "invalid",
        title: "new document",
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("collectionId: Invalid UUID");
  });

  it("should succeed if collectionId is null", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: null,
        title: "new document",
        text: "hello",
      },
    });
    expect(res.status).toEqual(200);
  });

  it("should succeed with specific createdAt date in the past", async () => {
    const user = await buildUser();
    const createdAt = new Date().toISOString();
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: null,
        title: "new document",
        createdAt,
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.createdAt).toEqual(createdAt);
    expect(body.data.updatedAt).toEqual(createdAt);
  });

  it("should fail with createdAt date in the future", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: null,
        title: "new document",
        createdAt: addMinutes(new Date(), 1).toISOString(),
        text: "hello",
      },
    });
    expect(res.status).toEqual(400);
  });

  it("should fail for invalid parentDocumentId", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const res = await server.post("/api/documents.create", user, {
      body: {
        parentDocumentId: "invalid",
        title: "new document",
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("parentDocumentId: Invalid UUID");
  });

  it("should create as a new document with icon", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: collection.id,
        icon: "🚢",
        title: "new document",
        text: "hello",
        publish: true,
      },
    });
    const body = await res.json();
    const newDocument = await Document.findByPk(body.data.id);
    expect(res.status).toEqual(200);
    expect(newDocument!.parentDocumentId).toBe(null);
    expect(newDocument!.collectionId).toBe(collection.id);
    expect(newDocument!.icon).toBe("🚢");
    expect(body.policies[0].abilities.update).toBeTruthy();
  });

  it("should create a draft document not belonging to any collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const res = await server.post("/api/documents.create", user, {
      body: {
        title: "draft document",
        text: "draft document without collection",
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("draft document");
    expect(body.data.text).toBe("draft document without collection");
    expect(body.data.collectionId).toBeNull();
  });

  it("should allow creating a draft template without a collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const res = await server.post("/api/documents.create", user, {
      body: {
        template: true,
        title: "template",
        text: "template without collection",
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.collectionId).toBeNull();
  });

  it("should not allow publishing without specifying the collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const res = await server.post("/api/documents.create", user, {
      body: {
        title: "title",
        text: "text",
        publish: true,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(400);
    expect(body.message).toBe(
      "collectionId or parentDocumentId is required to publish"
    );
  });

  it("should not allow very long titles", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: collection.id,
        title:
          "This is a really long title that is not acceptable to Outline because it is so ridiculously long that we need to have a limit somewhere",
        text: " ",
      },
    });
    expect(res.status).toEqual(400);
  });

  // The length of UTF-8 "🛡" is 2 according to "🛡".length in node,
  // so the length of the title totals to be 101.
  // This test should not pass but does because length of the character
  // calculated by lodash's size function is _.size('🛡') == 1.
  // So the sentence's length comes out to be exactly 100.
  it("should count variable length unicode character using lodash's size function", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        collectionId: collection.id,
        title:
          "This text would be exactly 100 chars long if the following unicode character was counted as 1 char 🛡",
        text: " ",
      },
    });
    expect(res.status).toEqual(200);
  });

  it("should create as a child and add to collection if published", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        parentDocumentId: document.id,
        title: "new document",
        text: "hello",
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("new document");
    expect(body.policies[0].abilities.update).toBeTruthy();
  });

  it("should error with invalid parentDocument", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const res = await server.post("/api/documents.create", user, {
      body: {
        parentDocumentId: "d7a4eb73-fac1-4028-af45-d7e34d54db8e",
        title: "new document",
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(403);
    expect(body).toMatchSnapshot();
  });

  it("should create as a child and not add to collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    const res = await server.post("/api/documents.create", user, {
      body: {
        parentDocumentId: document.id,
        title: "new document",
        text: "hello",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("new document");
    expect(body.policies[0].abilities.update).toBeTruthy();
  });
});

describe("#documents.update", () => {
  it("should update document details in the root", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      icon: "library",
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
        text: "Updated text",
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("Updated title");
    expect(body.data.text).toBe("Updated text");
    expect(body.data.icon).toBe("library");
    const events = await Event.findAll({
      where: {
        teamId: document.teamId,
      },
    });
    expect(events.length).toEqual(1);
  });

  it("should not allow publishing a draft without specifying the collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const document = await buildDraftDocument({
      teamId: team.id,
      userId: user.id,
      collectionId: null,
    });

    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
        text: "Updated text",
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);

    expect(body.message).toBe(
      "collectionId is required to publish a draft without collection"
    );
  });

  it("should successfully publish a draft", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDraftDocument({
      title: "title",
      text: "text",
      teamId: team.id,
      userId: user.id,
      collectionId: null,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
        text: "Updated text",
        collectionId: collection.id,
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.collectionId).toBe(collection.id);
    expect(body.data.title).toBe("Updated title");
    expect(body.data.text).toBe("Updated text");
  });

  it("should not allow publishing by another collection's user", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    const anotherTeam = await buildTeam();
    user.teamId = anotherTeam.id;
    await user.save();
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
        text: "Updated text",
        collectionId: collection.id,
        publish: true,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should fail to update an invalid icon value", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        icon: ":)",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);

    expect(body.message).toBe("icon: Invalid input");
  });

  it("should successfully update the icon", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        icon: "beaker",
        color: "#FFDDEE",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.icon).toBe("beaker");
    expect(body.data.color).toBe("#FFDDEE");
  });

  it("should successfully remove the icon", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      icon: "beaker",
      color: "#FFDDEE",
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        icon: null,
        color: null,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.icon).toBeNull();
    expect(body.data.color).toBeNull();
  });

  it("should allow publishing document in private collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
      permission: null,
    });
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await UserMembership.update(
      {
        userId: user.id,
        permission: CollectionPermission.ReadWrite,
      },
      {
        where: {
          createdById: user.id,
          collectionId: collection.id,
        },
      }
    );
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        collectionId: collection.id,
        title: "Updated title",
        text: "Updated text",
        publish: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.publishedAt).toBeTruthy();
    expect(body.policies[0].abilities.update).toBeTruthy();
    const events = await Event.findAll({
      where: {
        teamId: document.teamId,
      },
    });
    expect(events.length).toEqual(1);
  });

  it("should not edit archived document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
        text: "Updated text",
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should update document details for children", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    collection.documentStructure = [
      {
        id: "af1da94b-9591-4bab-897c-11774b804b77",
        url: "/d/some-beef-RSZwQDsfpc",
        title: "some beef",
        children: [
          {
            id: "ab1da94b-9591-4bab-897c-11774b804b66",
            url: "/d/another-doc-RSZwQDsfpc",
            title: "Another doc",
            children: [],
          },
          { ...(await document.toNavigationNode()), children: [] },
        ],
      },
    ];
    await collection.save();
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated title",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("Updated title");
  });

  it("allows editing by read-write collection user", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
      permission: null,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });

    await UserMembership.update(
      {
        createdById: user.id,
        permission: CollectionPermission.ReadWrite,
      },
      {
        where: {
          collectionId: collection.id,
          userId: user.id,
        },
      }
    );
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Changed text",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.title).toBe("Changed text");
    expect(body.data.updatedBy.id).toBe(user.id);
    expect(body.policies[0].abilities.update).toBeTruthy();
  });

  it("does not allow editing by read-only collection user", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
      permission: null,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    await UserMembership.update(
      {
        createdById: user.id,
        permission: CollectionPermission.Read,
      },
      {
        where: {
          collectionId: collection.id,
          userId: user.id,
        },
      }
    );
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        text: "Changed text",
      },
    });
    expect(res.status).toEqual(403);
  });

  it("does not allow editing in read-only collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    collection.permission = CollectionPermission.Read;
    await collection.save();
    await UserMembership.destroy({
      where: {
        userId: user.id,
        collectionId: collection.id,
      },
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        text: "Changed text",
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should append document with text", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        text: "Additional text",
        append: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.text).toBe(document.text + "Additional text");
    expect(body.data.updatedBy.id).toBe(user.id);
  });

  it("should require text while appending", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated Title",
        append: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body).toMatchSnapshot();
  });

  it("should allow setting empty text", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: "Updated Title",
        text: "",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.text).toBe("");
  });

  it("should not produce event if nothing changes", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        title: document.title,
      },
    });
    expect(res.status).toEqual(200);
    const events = await Event.findAll({
      where: {
        teamId: document.teamId,
      },
    });
    expect(events.length).toEqual(0);
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.update", {
      body: {
        id: document.id,
        text: "Updated",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });

  it("should require authorization", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        text: "Updated",
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should fail for invalid collectionId", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const res = await server.post("/api/documents.update", user, {
      body: {
        id: document.id,
        text: "Updated",
        collectionId: "invalid",
      },
    });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.message).toBe("collectionId: Invalid UUID");
  });

  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.update", user, {
      body: {
        text: "Updated",
      },
    });
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.message).toBe("id: Must be a valid UUID or slug");
  });
});

describe("#documents.archive", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.archive", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should allow archiving document", async () => {
    const admin = await buildAdmin();
    const user = await buildUser({ teamId: admin.teamId });
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: admin.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.updatedBy.id).toEqual(user.id);
    expect(body.data.archivedAt).toBeTruthy();
  });

  it("should persist and return an archive reason when provided", async () => {
    const admin = await buildAdmin();
    const user = await buildUser({ teamId: admin.teamId });
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: admin.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "No longer relevant to the current project",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedReason).toEqual(
      "No longer relevant to the current project"
    );
  });

  it("should store no reason when none is provided", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedReason).toBeNull();
  });

  it("should store no reason when the reason is empty", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedAt).toBeTruthy();
    expect(body.data.archivedReason).toBeNull();
  });

  it("should store no reason when the reason is only whitespace", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "   \n\t  ",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedReason).toBeNull();
  });

  it("should trim whitespace around the reason", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "  Superseded by the 2026 guide  ",
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedReason).toEqual("Superseded by the 2026 guide");
  });

  it("should allow a reason at the maximum length", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const reason = "a".repeat(DocumentValidation.maxArchivedReasonLength);
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedReason).toEqual(reason);
  });

  it("should reject a reason over the maximum length", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "a".repeat(DocumentValidation.maxArchivedReasonLength + 1),
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toContain("reason");

    // The document must not have been archived
    const reloaded = await Document.findByPk(document.id);
    expect(reloaded?.archivedAt).toBeNull();
    expect(reloaded?.archivedReason).toBeNull();
  });

  it("should not copy the reason to child documents", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const child = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      parentDocumentId: document.id,
    });
    const res = await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "Project finished",
      },
    });
    expect(res.status).toEqual(200);

    await child.reload();
    expect(child.archivedAt).toBeTruthy();
    expect(child.archivedReason).toBeNull();
  });

  it("should clear the reason when the document is restored", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });
    await server.post("/api/documents.archive", user, {
      body: {
        id: document.id,
        reason: "Project finished",
      },
    });
    const res = await server.post("/api/documents.restore", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.archivedAt).toBeNull();
    expect(body.data.archivedReason).toBeNull();
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.archive", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });
});

describe("#documents.review", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.review", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.review", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should mark the document as reviewed", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      lastEditedAt: subDays(new Date(), 365),
    });

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.reviewedAt).toBeTruthy();
    expect(body.data.reviewedById).toEqual(user.id);
    expect(body.policies[0].abilities.markReviewed).toEqual(true);

    const reloaded = await Document.findByPk(document.id, {
      rejectOnEmpty: true,
    });
    expect(reloaded.reviewedAt).toBeTruthy();
    expect(reloaded.reviewedById).toEqual(user.id);
  });

  it("should not edit the document or create a revision", async () => {
    const user = await buildUser();
    const lastEditedAt = subDays(new Date(), 365);
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      lastEditedAt,
    });
    const before = await Document.findByPk(document.id, {
      rejectOnEmpty: true,
    });
    const revisions = await Revision.count({
      where: { documentId: document.id },
    });

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(200);

    const after = await Document.findByPk(document.id, {
      rejectOnEmpty: true,
    });
    expect(after.updatedAt.toISOString()).toEqual(
      before.updatedAt.toISOString()
    );
    expect(after.lastEditedAt?.toISOString()).toEqual(
      lastEditedAt.toISOString()
    );
    expect(after.text).toEqual(before.text);
    expect(after.revisionCount).toEqual(before.revisionCount);
    expect(
      await Revision.count({ where: { documentId: document.id } })
    ).toEqual(revisions);
  });

  it("should still increment the revision count for edits", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });

    await server.post("/api/documents.review", user, {
      body: { id: document.id },
    });
    const reviewed = await Document.findByPk(document.id, {
      rejectOnEmpty: true,
    });

    const res = await server.post("/api/documents.update", user, {
      body: { id: document.id, title: "Edited after review" },
    });
    expect(res.status).toEqual(200);

    const edited = await Document.findByPk(document.id, {
      rejectOnEmpty: true,
    });
    expect(edited.revisionCount).toEqual(reviewed.revisionCount + 1);
  });

  it("should record a review event in the document history", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });

    await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });

    const events = await Event.findAll({
      where: {
        documentId: document.id,
        name: "documents.review",
      },
    });
    expect(events.length).toEqual(1);
    expect(events[0].actorId).toEqual(user.id);

    const res = await server.post("/api/events.list", user, {
      body: {
        documentId: document.id,
        events: ["documents.review"],
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.map((event: { name: string }) => event.name)).toEqual([
      "documents.review",
    ]);
  });

  it("should store the review date in the collection structure", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    const reloaded = await Collection.findByPk(collection.id, {
      includeDocumentStructure: true,
      rejectOnEmpty: true,
    });
    const node = reloaded.documentStructure?.find(
      (item) => item.id === document.id
    );
    expect(node?.reviewedAt).toEqual(body.data.reviewedAt);
  });

  it("should not rewrite the collection structure for repeat reviews within a day", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    const first = await server.post("/api/documents.review", user, {
      body: { id: document.id },
    });
    const firstBody = await first.json();
    const afterFirst = await Collection.findByPk(collection.id, {
      includeDocumentStructure: true,
      rejectOnEmpty: true,
    });

    const second = await server.post("/api/documents.review", user, {
      body: { id: document.id },
    });
    const secondBody = await second.json();
    expect(secondBody.data.reviewedAt).not.toEqual(firstBody.data.reviewedAt);

    const afterSecond = await Collection.findByPk(collection.id, {
      includeDocumentStructure: true,
      rejectOnEmpty: true,
    });
    const node = afterSecond.documentStructure?.find(
      (item) => item.id === document.id
    );
    expect(node?.reviewedAt).toEqual(firstBody.data.reviewedAt);
    expect(afterSecond.updatedAt.toISOString()).toEqual(
      afterFirst.updatedAt.toISOString()
    );
  });

  it("should refresh the collection structure when the last review is over a day old", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      reviewedAt: subDays(new Date(), 2),
    });

    const res = await server.post("/api/documents.review", user, {
      body: { id: document.id },
    });
    const body = await res.json();

    const reloaded = await Collection.findByPk(collection.id, {
      includeDocumentStructure: true,
      rejectOnEmpty: true,
    });
    const node = reloaded.documentStructure?.find(
      (item) => item.id === document.id
    );
    expect(node?.reviewedAt).toEqual(body.data.reviewedAt);
  });

  it("should not allow users without edit access", async () => {
    const user = await buildUser();
    const viewer = await buildViewer({ teamId: user.teamId });
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
    });

    const res = await server.post("/api/documents.review", viewer, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should not allow users from another team", async () => {
    const document = await buildDocument();
    const user = await buildUser();

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should not allow reviewing a draft", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should not allow reviewing an archived document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      archivedAt: new Date(),
    });

    const res = await server.post("/api/documents.review", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });
});

describe("#documents.delete", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.delete", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should allow deleting document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.success).toEqual(true);
  });

  it("should delete a draft without collection", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      teamId: user.teamId,
      userId: user.id,
      deletedAt: null,
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });

    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.success).toEqual(true);

    const deletedDoc = await Document.findByPk(document.id, {
      paranoid: false,
    });
    expect(deletedDoc).toBeDefined();
    expect(deletedDoc).not.toBeNull();
    expect(deletedDoc?.deletedAt).toBeTruthy();
  });

  it("should not allow deleting another user's draft without collection", async () => {
    const user = await buildUser();
    const anotherUser = await buildUser({ teamId: user.teamId });
    const document = await buildDraftDocument({
      teamId: user.teamId,
      userId: anotherUser.id,
      collectionId: null,
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });

    expect(res.status).toEqual(403);
  });

  it("should delete a draft under deleted collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      createdById: user.id,
      teamId: user.teamId,
      deletedAt: new Date(),
    });
    const document = await buildDocument({
      createdById: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      publishedAt: null,
    });

    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });

    expect(res.status).toBe(200);
    const deletedDoc = await Document.findByPk(document.id, {
      paranoid: false,
    });
    expect(deletedDoc).not.toBe(null);
    expect(deletedDoc?.deletedAt).not.toBe(null);
  });

  it("should allow permanently deleting a document as admin", async () => {
    const user = await buildAdmin();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
        permanent: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.success).toEqual(true);
  });

  it("should not allow permanently deleting a document as non-admin", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const document = await buildDocument({
      userId: user.id,
      teamId: team.id,
    });
    await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
        permanent: true,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(403);
    expect(body.message).toEqual("Authorization error");
  });

  it("should allow deleting document without collection", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: team.id,
    });
    // delete collection without hooks to trigger document deletion
    await collection.destroy({
      hooks: false,
    });
    const res = await server.post("/api/documents.delete", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.success).toEqual(true);
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.delete", {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });
});

describe("#documents.unpublish", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.unpublish", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should unpublish a document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.createdBy.id).toEqual(user.id);
    expect(body.data.updatedBy.id).toEqual(user.id);
    expect(body.policies[0].abilities.createChildDocument).toEqual(false);
    expect(body.policies[0].abilities.update).toBeTruthy();

    const reloaded = await Document.unscoped().findByPk(document.id);
    expect(reloaded!.createdById).toEqual(user.id);
  });

  it("should unpublish a document with archived children", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const child = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      parentDocumentId: document.id,
    });
    await withAPIContext(user, (ctx) => child.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.updatedBy.id).toEqual(user.id);
  });

  it("should unpublish another users document", async () => {
    const team = await buildTeam();
    const user = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      userId: user.id,
      teamId: team.id,
    });
    const document = await buildDocument({
      teamId: user.teamId,
      collectionId: collection.id,
    });
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.id).toEqual(document.id);
    expect(body.data.publishedAt).toBeNull();
    expect(body.data.updatedBy.id).toEqual(user.id);

    const reloaded = await Document.unscoped().findByPk(document.id);
    expect(reloaded!.createdById).toEqual(user.id);
  });

  it("should fail to unpublish a draft document", async () => {
    const user = await buildUser();
    const document = await buildDraftDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should fail to unpublish a deleted document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.destroyWithCtx(ctx));
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should fail to unpublish an archived document", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
    });
    await withAPIContext(user, (ctx) => document.archiveWithCtx(ctx));
    const res = await server.post("/api/documents.unpublish", user, {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.unpublish", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });
});

describe("#documents.users", () => {
  it("should return all users when collection is not private", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const [alan, bret, ken] = await Promise.all([
      buildUser({
        name: "Alan Kay",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Bret Victor",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Ken Thompson",
        teamId: user.teamId,
      }),
    ]);

    const res = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.length).toBe(4);

    const memberIds = body.data.map((u: User) => u.id);
    expect(memberIds).toContain(alan.id);
    expect(memberIds).toContain(bret.id);
    expect(memberIds).toContain(ken.id);
    expect(memberIds).toContain(user.id);
  });

  it("should return collection users when collection is private", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const [alan, ken] = await Promise.all([
      buildUser({
        name: "Alan Kay",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Ken",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Bret Victor",
        teamId: user.teamId,
      }),
    ]);

    await UserMembership.create({
      createdById: alan.id,
      collectionId: collection.id,
      userId: alan.id,
      permission: CollectionPermission.ReadWrite,
    });

    await UserMembership.create({
      createdById: ken.id,
      documentId: document.id,
      userId: ken.id,
      permission: DocumentPermission.ReadWrite,
    });

    const res = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.length).toBe(3);

    const memberIds = body.data.map((u: User) => u.id);
    expect(memberIds).toContain(user.id);
    expect(memberIds).toContain(alan.id);
    expect(memberIds).toContain(ken.id);
  });

  it("should return document users with names matching the search query", async () => {
    const user = await buildUser({
      // Ensure the generated name doesn't match
      name: "zzz",
    });
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const [alan, bret, ken, jamie] = await Promise.all([
      buildUser({
        name: "Alan Kay",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Brët Victor",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Ken Thompsoń",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Jámie Zawinsky",
        teamId: user.teamId,
      }),
    ]);
    const group = await buildGroup({
      name: "Hackers",
      createdById: user.id,
      teamId: user.teamId,
    });

    // add people to group
    await Promise.all([
      group.$add("user", ken, {
        through: {
          createdById: user.id,
        },
      }),
      group.$add("user", jamie, {
        through: {
          createdById: user.id,
        },
      }),
    ]);

    // add people and groups to collection
    await Promise.all([
      UserMembership.create({
        collectionId: collection.id,
        userId: alan.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: bret.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: ken.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      GroupMembership.create({
        collectionId: collection.id,
        groupId: group.id,
        permission: CollectionPermission.ReadWrite,
        createdById: user.id,
      }),
    ]);

    const res = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
        query: "Al",
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.length).toBe(1);
    expect(body.data[0].id).toContain(alan.id);
    expect(body.data[0].name).toBe(alan.name);

    const anotherRes = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
        query: "e",
      },
    });
    const anotherBody = await anotherRes.json();

    expect(anotherRes.status).toBe(200);
    expect(anotherBody.data.length).toBe(3);
    const memberIds = anotherBody.data.map((u: User) => u.id);
    const memberNames = anotherBody.data.map((u: User) => u.name);
    expect(memberIds).toContain(bret.id);
    expect(memberIds).toContain(ken.id);
    expect(memberIds).toContain(jamie.id);
    expect(memberNames).toContain(bret.name);
    expect(memberNames).toContain(ken.name);
    expect(memberNames).toContain(jamie.name);
  });

  it("should return document users with id matching userId", async () => {
    const user = await buildUser({
      // Ensure the generated name doesn't match
      name: "zzz",
    });
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const [alan, bret, ken, jamie] = await Promise.all([
      buildUser({
        name: "Alan Kay",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Brët Victor",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Ken Thompsoń",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Jámie Zawinsky",
        teamId: user.teamId,
      }),
    ]);
    const group = await buildGroup({
      name: "Hackers",
      createdById: user.id,
      teamId: user.teamId,
    });

    // add people to group
    await group.$add("user", ken, {
      through: {
        createdById: user.id,
      },
    });

    // add people and groups to collection
    await Promise.all([
      UserMembership.create({
        collectionId: collection.id,
        userId: alan.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: bret.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: ken.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      GroupMembership.create({
        collectionId: collection.id,
        groupId: group.id,
        permission: CollectionPermission.ReadWrite,
        createdById: user.id,
      }),
    ]);

    const res = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
        userId: alan.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.length).toBe(1);
    expect(body.data[0].id).toContain(alan.id);
    expect(body.data[0].name).toBe(alan.name);

    const anotherRes = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
        userId: jamie.id,
      },
    });
    const anotherBody = await anotherRes.json();

    expect(anotherRes.status).toBe(200);
    expect(anotherBody.data.length).toBe(0);
  });

  it("should not return suspended or guest users", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      userId: user.id,
      teamId: user.teamId,
    });
    const [alan, bret, ken] = await Promise.all([
      buildUser({
        name: "Alan Kay",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Bret Victor",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Ken Thompson",
        teamId: user.teamId,
      }),
      buildUser({
        name: "Guest",
        teamId: user.teamId,
        role: UserRole.Guest,
      }),
    ]);

    // add people to collection
    await Promise.all([
      UserMembership.create({
        collectionId: collection.id,
        userId: alan.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: bret.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
      UserMembership.create({
        collectionId: collection.id,
        userId: ken.id,
        permission: CollectionPermission.Read,
        createdById: user.id,
      }),
    ]);

    // suspend Alan
    alan.suspendedAt = new Date();
    await alan.save();

    const res = await server.post("/api/documents.users", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.length).toBe(3);

    const memberIds = body.data.map((u: User) => u.id);
    expect(memberIds).not.toContain(alan.id);
    expect(memberIds).toContain(bret.id);
    expect(memberIds).toContain(ken.id);
  });
});

describe("document permission management authorization", () => {
  it("should prevent collection read_write members from managing document users and groups", async () => {
    const team = await buildTeam();
    const actor = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      permission: CollectionPermission.ReadWrite,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const member = await buildUser({ teamId: team.id });
    const group = await buildGroup({ teamId: team.id });

    await expectCannotManageDocumentPermissions({
      actor,
      document,
      member,
      group,
    });
  });

  it("should allow collection admins to manage document users and groups", async () => {
    const team = await buildTeam();
    const admin = await buildAdmin({ teamId: team.id });
    const actor = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      userId: admin.id,
      permission: null,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const member = await buildUser({ teamId: team.id });
    const group = await buildGroup({ teamId: team.id });
    await collection.$add("user", actor, {
      through: {
        permission: CollectionPermission.Admin,
        createdById: admin.id,
      },
    });

    await expectCanManageDocumentPermissions({
      actor,
      document,
      member,
      group,
    });
  });

  it("should allow workspace admins with read access to manage document users and groups", async () => {
    const team = await buildTeam();
    const actor = await buildAdmin({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      permission: CollectionPermission.Read,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const member = await buildUser({ teamId: team.id });
    const group = await buildGroup({ teamId: team.id });

    await expectCanManageDocumentPermissions({
      actor,
      document,
      member,
      group,
    });
  });

  it("should allow direct document admins to manage users and groups", async () => {
    const team = await buildTeam();
    const actor = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      permission: null,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const member = await buildUser({ teamId: team.id });
    const group = await buildGroup({ teamId: team.id });
    await UserMembership.create({
      userId: actor.id,
      documentId: document.id,
      permission: DocumentPermission.Admin,
      createdById: actor.id,
    });

    await expectCanManageDocumentPermissions({
      actor,
      document,
      member,
      group,
    });
  });

  it("should prevent direct document read_write members from managing users and groups", async () => {
    const team = await buildTeam();
    const actor = await buildUser({ teamId: team.id });
    const collection = await buildCollection({
      teamId: team.id,
      permission: null,
    });
    const document = await buildDocument({
      teamId: team.id,
      collectionId: collection.id,
    });
    const member = await buildUser({ teamId: team.id });
    const group = await buildGroup({ teamId: team.id });
    await UserMembership.create({
      userId: actor.id,
      documentId: document.id,
      permission: DocumentPermission.ReadWrite,
      createdById: actor.id,
    });

    await expectCannotManageDocumentPermissions({
      actor,
      document,
      member,
      group,
    });
  });
});

describe("#documents.add_user", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.add_user", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.add_user", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should fail with status 400 bad request if user attempts to invite themself", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: user.id,
      },
    });

    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("You cannot invite yourself");
  });

  it("should succeed with status 200 ok", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const member = await buildUser({ teamId: user.teamId });

    const res = await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });

    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data).not.toBeFalsy();
    expect(body.data.users).not.toBeFalsy();
    expect(body.data.users).toHaveLength(1);
    expect(body.data.users[0].id).toEqual(member.id);
    expect(body.data.memberships).not.toBeFalsy();
    expect(body.data.memberships[0].userId).toEqual(member.id);
    expect(body.data.memberships[0].documentId).toEqual(document.id);
    expect(body.data.memberships[0].permission).toEqual(
      DocumentPermission.ReadWrite
    );
  });
});

describe("#documents.remove_user", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.remove_user", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const res = await server.post("/api/documents.remove_user", {
      body: {
        id: document.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should require authorization", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const anotherUser = await buildUser({
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.remove_user", user, {
      body: {
        id: document.id,
        userId: anotherUser.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should remove user from document", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const member = await buildUser({
      teamId: user.teamId,
    });
    await server.post("/api/documents.add_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    let users = await document.$get("users");
    expect(users.length).toEqual(1);
    const res = await server.post("/api/documents.remove_user", user, {
      body: {
        id: document.id,
        userId: member.id,
      },
    });
    users = await document.$get("users");
    expect(res.status).toEqual(200);
    expect(users.length).toEqual(0);
  });
});

describe("#documents.add_group", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.add_group", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const group = await buildGroup();
    const res = await server.post("/api/documents.add_group", {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should require authorization", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const group = await buildGroup({
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should require group in team", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup();
    const res = await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should add group to document", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup({
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    const body = await res.json();
    const groupMemberships = await GroupMembership.findAll({
      where: { documentId: document.id },
    });
    expect(res.status).toEqual(200);
    expect(groupMemberships.length).toEqual(1);
    expect(body.data).not.toBeFalsy();
    expect(body.data.groupMemberships).not.toBeFalsy();
    expect(body.data.groupMemberships).toHaveLength(1);
    expect(body.data.groupMemberships[0].groupId).toEqual(group.id);
    expect(body.data.groupMemberships[0].documentId).toEqual(document.id);
    expect(body.data.groupMemberships[0].permission).toEqual(
      DocumentPermission.ReadWrite
    );
  });

  it("should add group to document with custom permission", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup({
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
        permission: DocumentPermission.Read,
      },
    });
    const body = await res.json();
    const groupMemberships = await GroupMembership.findAll({
      where: { documentId: document.id },
    });
    expect(res.status).toEqual(200);
    expect(groupMemberships.length).toEqual(1);
    expect(body.data.groupMemberships[0].permission).toEqual(
      DocumentPermission.Read
    );
  });

  it("should update existing group membership permission", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup({
      teamId: user.teamId,
    });

    // First add with Read permission
    await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
        permission: DocumentPermission.Read,
      },
    });

    // Then update to ReadWrite permission
    const res = await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
        permission: DocumentPermission.ReadWrite,
      },
    });

    const body = await res.json();
    const groupMemberships = await GroupMembership.findAll({
      where: { documentId: document.id },
    });
    expect(res.status).toEqual(200);
    expect(groupMemberships.length).toEqual(1);
    expect(body.data.groupMemberships[0].permission).toEqual(
      DocumentPermission.ReadWrite
    );

    // Verify only one membership exists
    const memberships = await GroupMembership.findAll({
      where: {
        documentId: document.id,
        groupId: group.id,
      },
    });
    expect(memberships.length).toEqual(1);
  });
});

describe("#documents.remove_group", () => {
  it("should require id", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.remove_group", user);
    const body = await res.json();
    expect(res.status).toEqual(400);
    expect(body.message).toEqual("id: Must be a valid UUID or slug");
  });

  it("should require authentication", async () => {
    const document = await buildDocument();
    const group = await buildGroup();
    const res = await server.post("/api/documents.remove_group", {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(401);
  });

  it("should require authorization", async () => {
    const document = await buildDocument();
    const user = await buildUser();
    const group = await buildGroup({
      teamId: user.teamId,
    });
    const res = await server.post("/api/documents.remove_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should require group in team", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup();
    const res = await server.post("/api/documents.remove_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });
    expect(res.status).toEqual(403);
  });

  it("should remove group from document", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup({
      teamId: user.teamId,
    });

    // First add the group
    await server.post("/api/documents.add_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });

    let groupMemberships = await GroupMembership.findAll({
      where: { documentId: document.id },
    });
    expect(groupMemberships.length).toEqual(1);

    // Then remove the group
    const res = await server.post("/api/documents.remove_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });

    groupMemberships = await GroupMembership.findAll({
      where: { documentId: document.id },
    });
    expect(res.status).toEqual(200);
    expect(groupMemberships.length).toEqual(0);
  });

  it("should fail when group membership does not exist", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      createdById: user.id,
      permission: null,
    });
    const document = await buildDocument({
      collectionId: collection.id,
      createdById: user.id,
      teamId: user.teamId,
    });
    const group = await buildGroup({
      teamId: user.teamId,
    });

    // Try to remove group that was never added
    const res = await server.post("/api/documents.remove_group", user, {
      body: {
        id: document.id,
        groupId: group.id,
      },
    });

    expect(res.status).toEqual(404);
  });
});

describe("#documents.memberships", () => {
  let actor: User, document: Document;
  beforeEach(async () => {
    actor = await buildUser();
    const collection = await buildCollection({
      teamId: actor.teamId,
      createdById: actor.id,
      permission: null,
    });
    document = await buildDocument({
      collectionId: collection.id,
      createdById: actor.id,
      teamId: actor.teamId,
    });
  });

  it("should return members in document", async () => {
    const members = await Promise.all([
      buildUser({ teamId: actor.teamId }),
      buildUser({ teamId: actor.teamId }),
    ]);
    await Promise.all([
      server.post("/api/documents.add_user", actor, {
        body: {
          id: document.id,
          userId: members[0].id,
        },
      }),
      server.post("/api/documents.add_user", actor, {
        body: {
          id: document.id,
          userId: members[1].id,
        },
      }),
    ]);
    const res = await server.post("/api/documents.memberships", actor, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.users.length).toEqual(2);
    expect(body.data.users.map((u: User) => u.id).includes(members[0].id)).toBe(
      true
    );
    expect(body.data.users.map((u: User) => u.id).includes(members[1].id)).toBe(
      true
    );
  });

  it("should allow filtering members in document by permission", async () => {
    const members = await Promise.all([
      buildUser({ teamId: actor.teamId }),
      buildUser({ teamId: actor.teamId }),
    ]);
    await Promise.all([
      server.post("/api/documents.add_user", actor, {
        body: {
          id: document.id,
          userId: members[0].id,
          permission: DocumentPermission.ReadWrite,
        },
      }),
      server.post("/api/documents.add_user", actor, {
        body: {
          id: document.id,
          userId: members[1].id,
          permission: DocumentPermission.Read,
        },
      }),
    ]);
    const res = await server.post("/api/documents.memberships", actor, {
      body: {
        id: document.id,
        permission: DocumentPermission.Read,
      },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.users.length).toEqual(1);
    expect(body.data.users[0].id).toEqual(members[1].id);
  });
});

describe("#documents.duplicate", () => {
  it("should require authentication", async () => {
    const res = await server.post("/api/documents.duplicate");
    expect(res.status).toEqual(401);
  });

  it("should duplicate a document with fullWidth property", async () => {
    const user = await buildUser();
    const document = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      fullWidth: true,
    });

    const res = await server.post("/api/documents.duplicate", user, {
      body: {
        id: document.id,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.documents).toHaveLength(1);
    expect(body.data.documents[0].fullWidth).toBe(true);
  });

  it("should duplicate child documents with fullWidth property when recursive=true", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const parent = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      fullWidth: true,
    });
    await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: collection.id,
      parentDocumentId: parent.id,
      fullWidth: true,
    });

    const res = await server.post("/api/documents.duplicate", user, {
      body: {
        id: parent.id,
        recursive: true,
      },
    });
    const body = await res.json();

    expect(res.status).toEqual(200);
    expect(body.data.documents).toHaveLength(2);
    expect(body.data.documents[0].fullWidth).toBe(true);
    expect(body.data.documents[1].fullWidth).toBe(true);
  });
});

describe("#documents.empty_trash", () => {
  it("should require authentication", async () => {
    const res = await server.post("/api/documents.empty_trash");
    const body = await res.json();
    expect(res.status).toEqual(401);
    expect(body).toMatchSnapshot();
  });
  it("should allow admin users", async () => {
    const user = await buildAdmin();
    const res = await server.post("/api/documents.empty_trash", user);
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.success).toEqual(true);
  });
  it("should not allow non-admin users", async () => {
    const user = await buildUser();
    const res = await server.post("/api/documents.empty_trash", user);
    const body = await res.json();
    expect(res.status).toEqual(403);
    expect(body).toMatchSnapshot();
  });
});

describe("#documents.documents", () => {
  it("should return document tree for a document in a collection", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const parent = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });
    const child1 = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
      parentDocumentId: parent.id,
      title: "Child 1",
    });
    const child2 = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
      parentDocumentId: parent.id,
      title: "Child 2",
    });

    const res = await server.post("/api/documents.documents", user, {
      body: {
        id: parent.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.id).toBe(parent.id);
    const childIds = body.data.children.map((node: { id: string }) => node.id);
    expect(childIds).toContain(child1.id);
    expect(childIds).toContain(child2.id);
  });

  it("should have empty children nodes if document has no children", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const parent = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.documents", user, {
      body: {
        id: parent.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.id).toBe(parent.id);
    expect(body.data.children.length).toBe(0);
  });

  it("should return undefined if document is not part of a collection", async () => {
    const user = await buildUser();
    const doc = await buildDocument({
      userId: user.id,
      teamId: user.teamId,
      collectionId: null,
    });

    const res = await server.post("/api/documents.documents", user, {
      body: {
        id: doc.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toBeUndefined();
  });

  it("should require authentication", async () => {
    const user = await buildUser();
    const collection = await buildCollection({
      userId: user.id,
      teamId: user.teamId,
    });
    const parent = await buildDocument({
      userId: user.id,
      collectionId: collection.id,
      teamId: user.teamId,
    });

    const res = await server.post("/api/documents.documents", {
      body: {
        id: parent.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(401);
    expect(body).toMatchSnapshot();
  });

  it("should return 403 if user does not have access to the document", async () => {
    const user = await buildUser();
    const otherUser = await buildUser();
    const collection = await buildCollection({
      userId: otherUser.id,
      teamId: otherUser.teamId,
      permission: null,
    });
    const parent = await buildDocument({
      userId: otherUser.id,
      collectionId: collection.id,
      teamId: otherUser.teamId,
    });

    const res = await server.post("/api/documents.documents", user, {
      body: {
        id: parent.id,
      },
    });
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body).toMatchSnapshot();
  });
});

describe("review workflow", () => {
  async function buildReviewSetup() {
    const team = await buildTeam();
    team.setPreference(TeamPreference.ReviewWorkflow, true);
    await team.save();
    const author = await buildUser({ teamId: team.id });
    const reviewer = await buildUser({ teamId: team.id });
    const document = await buildDocument({
      userId: author.id,
      teamId: team.id,
    });
    return { team, author, reviewer, document };
  }

  function requestReview(user: User, id: string, reviewerId: string) {
    return server.post("/api/documents.request_review", user, {
      body: { id, reviewerId },
    });
  }

  describe("#documents.request_review", () => {
    it("should require reviewerId", async () => {
      const { author, document } = await buildReviewSetup();
      const res = await server.post("/api/documents.request_review", author, {
        body: { id: document.id },
      });
      expect(res.status).toEqual(400);
    });

    it("should request a review", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      const res = await requestReview(author, document.id, reviewer.id);
      const body = await res.json();

      expect(res.status).toEqual(200);
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
      expect(body.data.reviewerId).toEqual(reviewer.id);
      expect(body.data.reviewRequestedById).toEqual(author.id);

      const event = await Event.findOne({
        where: { name: "documents.review_requested", documentId: document.id },
      });
      expect(event?.data).toEqual({
        reviewerId: reviewer.id,
        previousReviewerId: null,
      });
    });

    it("should fail when the review workflow is disabled", async () => {
      const { team, author, reviewer, document } = await buildReviewSetup();
      team.setPreference(TeamPreference.ReviewWorkflow, false);
      await team.save();

      const res = await requestReview(author, document.id, reviewer.id);
      expect(res.status).toEqual(403);
    });

    it("should not allow users who cannot edit the document", async () => {
      const { team, reviewer, document } = await buildReviewSetup();
      const viewer = await buildViewer({ teamId: team.id });

      const res = await requestReview(viewer, document.id, reviewer.id);
      expect(res.status).toEqual(403);
    });

    it("should not allow requesting a review from yourself", async () => {
      const { author, document } = await buildReviewSetup();
      const res = await requestReview(author, document.id, author.id);
      const body = await res.json();

      expect(res.status).toEqual(400);
      expect(body.message).toEqual("You cannot review your own request");
    });

    it("should not allow a reviewer from another team", async () => {
      const { author, document } = await buildReviewSetup();
      const outsider = await buildUser();

      const res = await requestReview(author, document.id, outsider.id);
      expect(res.status).toEqual(403);
    });

    it("should replace an existing reviewer", async () => {
      const { team, author, reviewer, document } = await buildReviewSetup();
      const newReviewer = await buildUser({ teamId: team.id });
      await requestReview(author, document.id, reviewer.id);

      const res = await requestReview(author, document.id, newReviewer.id);
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.reviewerId).toEqual(newReviewer.id);

      const event = await Event.findOne({
        where: { name: "documents.review_requested", documentId: document.id },
        order: [["createdAt", "DESC"]],
      });
      expect(event?.data).toEqual({
        reviewerId: newReviewer.id,
        previousReviewerId: reviewer.id,
      });

      const approveRes = await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });
      expect(approveRes.status).toEqual(403);
    });

    it("should allow reviewing a draft the reviewer can access", async () => {
      const { team, author, reviewer } = await buildReviewSetup();
      const collection = await buildCollection({
        userId: author.id,
        teamId: team.id,
      });
      const draft = await buildDraftDocument({
        userId: author.id,
        teamId: team.id,
        collectionId: collection.id,
      });

      const res = await requestReview(author, draft.id, reviewer.id);
      expect(res.status).toEqual(200);
    });

    it("should require a draft to be shared with the reviewer first", async () => {
      const { team, author, reviewer } = await buildReviewSetup();
      const draft = await buildDraftDocument({
        userId: author.id,
        teamId: team.id,
        collectionId: null,
      });

      const res = await requestReview(author, draft.id, reviewer.id);
      const body = await res.json();
      expect(res.status).toEqual(400);
      expect(body.message).toEqual(
        "Share this document with the reviewer first"
      );

      await UserMembership.create({
        userId: reviewer.id,
        documentId: draft.id,
        permission: DocumentPermission.Read,
        createdById: author.id,
      });

      const sharedRes = await requestReview(author, draft.id, reviewer.id);
      expect(sharedRes.status).toEqual(200);
    });
  });

  describe("reviewer availability", () => {
    function getInfo(user: User, id: string) {
      return server
        .post("/api/documents.info", user, { body: { id } })
        .then((res) => res.json());
    }

    it("should reject a suspended reviewer", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await reviewer.update({ suspendedAt: new Date() });

      const res = await requestReview(author, document.id, reviewer.id);
      const body = await res.json();
      expect(res.status).toEqual(400);
      expect(body.message).toEqual(
        "This user is suspended and cannot review documents"
      );
    });

    it("should reject a deleted reviewer", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await reviewer.destroy();

      const res = await requestReview(author, document.id, reviewer.id);
      expect(res.status).toEqual(404);
    });

    it("should show an active reviewer as available", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const body = await getInfo(author, document.id);
      expect(body.data.reviewerUnavailable).toBe(false);
    });

    it("should show a suspended reviewer as unavailable", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      await reviewer.update({ suspendedAt: new Date() });

      const body = await getInfo(author, document.id);
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
      expect(body.data.reviewerUnavailable).toBe(true);
    });

    it("should show a deleted reviewer as unavailable", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      await reviewer.destroy();

      const body = await getInfo(author, document.id);
      expect(body.data.reviewerId).toEqual(reviewer.id);
      expect(body.data.reviewerUnavailable).toBe(true);
    });

    it("should show an unavailable reviewer after changes were requested", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      await server.post("/api/documents.request_changes", reviewer, {
        body: { id: document.id },
      });
      await reviewer.update({ suspendedAt: new Date() });

      const body = await getInfo(author, document.id);
      expect(body.data.reviewStatus).toEqual(
        DocumentReviewStatus.ChangesRequested
      );
      expect(body.data.reviewerUnavailable).toBe(true);
    });

    it("should allow choosing a new reviewer when the reviewer is unavailable", async () => {
      const { team, author, reviewer, document } = await buildReviewSetup();
      const newReviewer = await buildUser({ teamId: team.id });
      await requestReview(author, document.id, reviewer.id);
      await reviewer.update({ suspendedAt: new Date() });

      const res = await requestReview(author, document.id, newReviewer.id);
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.reviewerId).toEqual(newReviewer.id);
      expect(body.data.reviewerUnavailable).toBe(false);
    });
  });

  describe("reviewRequestedAt", () => {
    it("should return when the review was requested", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      const res = await requestReview(author, document.id, reviewer.id);
      const body = await res.json();

      const event = await Event.findOne({
        where: { name: "documents.review_requested", documentId: document.id },
      });
      expect(res.status).toEqual(200);
      expect(body.data.reviewRequestedAt).toEqual(
        event?.createdAt.toISOString()
      );
    });

    it("should show an edit made after the review was requested", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const updateRes = await server.post("/api/documents.update", author, {
        body: { id: document.id, text: "Changed after the request" },
      });
      expect(updateRes.status).toEqual(200);

      const res = await server.post("/api/documents.info", author, {
        body: { id: document.id },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
      expect(
        new Date(body.data.lastEditedAt).getTime() >
          new Date(body.data.reviewRequestedAt).getTime()
      ).toBe(true);
    });

    it("should not return it once the document is no longer in review", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });

      const res = await server.post("/api/documents.info", author, {
        body: { id: document.id },
      });
      const body = await res.json();
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.Approved);
      expect(body.data.reviewRequestedAt).toBeUndefined();
    });

    it("should not return it when the workflow is turned off", async () => {
      const { team, author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      team.setPreference(TeamPreference.ReviewWorkflow, false);
      await team.save();

      const res = await server.post("/api/documents.info", author, {
        body: { id: document.id },
      });
      const body = await res.json();
      expect(body.data.reviewRequestedAt).toBeUndefined();
    });
  });

  describe("#documents.approve", () => {
    it("should approve a document in review", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const res = await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.Approved);
    });

    it("should not allow users other than the reviewer", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const res = await server.post("/api/documents.approve", author, {
        body: { id: document.id },
      });
      expect(res.status).toEqual(403);
    });

    it("should not approve a document that is not in review", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });

      const res = await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });
      expect(res.status).toEqual(403);
    });

    it("should fail when the review workflow is disabled", async () => {
      const { team, author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);
      team.setPreference(TeamPreference.ReviewWorkflow, false);
      await team.save();

      const res = await server.post("/api/documents.approve", reviewer, {
        body: { id: document.id },
      });
      expect(res.status).toEqual(403);
    });
  });

  describe("review rules", () => {
    async function buildInReview() {
      const setup = await buildReviewSetup();
      await requestReview(setup.author, setup.document.id, setup.reviewer.id);
      return setup;
    }

    function post(path: string, user: User, body: Record<string, unknown>) {
      return server.post(`/api/${path}`, user, { body });
    }

    it.each([
      ["documents.approve", "documents.approve"],
      ["documents.approve", "documents.request_changes"],
    ])(
      "should let only one of %s and %s at the same time succeed",
      async (first, second) => {
        const { reviewer, document } = await buildInReview();

        const responses = await Promise.all([
          post(first, reviewer, { id: document.id }),
          post(second, reviewer, { id: document.id }),
        ]);

        expect(
          responses.map((res) => res.status).sort((a, b) => a - b)
        ).toEqual([200, 403]);
      }
    );

    it.each(["documents.approve", "documents.request_changes"])(
      "should explain when %s is used on a document no longer in review",
      async (path) => {
        const { reviewer, document } = await buildInReview();
        await post("documents.approve", reviewer, { id: document.id });

        const res = await post(path, reviewer, { id: document.id });
        const body = await res.json();
        expect(res.status).toEqual(403);
        expect(body.message).toEqual(
          "This document is no longer waiting for your review"
        );
      }
    );

    it.each(["documents.archive", "documents.delete"])(
      "should reject review actions after %s",
      async (path) => {
        const { author, reviewer, document } = await buildInReview();
        await post(path, author, { id: document.id });

        for (const action of [
          "documents.approve",
          "documents.request_changes",
        ]) {
          const res = await post(action, reviewer, { id: document.id });
          const body = await res.json();
          expect(res.status).toEqual(403);
          expect(body.message).not.toEqual(
            "This document is no longer waiting for your review"
          );
        }
        const res = await requestReview(author, document.id, reviewer.id);
        expect(res.status).toEqual(403);
      }
    );

    it("should show no review actions on an archived document", async () => {
      const { author, reviewer, document } = await buildInReview();
      await post("documents.archive", author, { id: document.id });

      for (const user of [author, reviewer]) {
        const res = await post("documents.info", user, { id: document.id });
        const body = await res.json();
        expect(body.policies[0].abilities.review).toBe(false);
        expect(body.policies[0].abilities.requestReview).toBe(false);
      }
    });

    it.each(["documents.archive", "documents.delete"])(
      "should keep the review status through %s and restore",
      async (path) => {
        const { author, document } = await buildInReview();
        await post(path, author, { id: document.id });

        await document.reload({ paranoid: false });
        expect(document.reviewStatus).toEqual(DocumentReviewStatus.InReview);

        const res = await post("documents.restore", author, {
          id: document.id,
        });
        const body = await res.json();
        expect(res.status).toEqual(200);
        expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
      }
    );

    it("should keep the review status when the document is moved", async () => {
      const { team, author, reviewer, document } = await buildInReview();
      const collection = await buildCollection({
        teamId: team.id,
        userId: author.id,
      });

      const res = await post("documents.move", author, {
        id: document.id,
        collectionId: collection.id,
      });
      expect(res.status).toEqual(200);

      const info = await post("documents.info", author, { id: document.id });
      const body = await info.json();
      expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
      expect(body.data.reviewerId).toEqual(reviewer.id);
    });
  });

  describe("#documents.request_changes", () => {
    it("should request changes on a document in review", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const res = await server.post(
        "/api/documents.request_changes",
        reviewer,
        {
          body: { id: document.id },
        }
      );
      const body = await res.json();
      expect(res.status).toEqual(200);
      expect(body.data.reviewStatus).toEqual(
        DocumentReviewStatus.ChangesRequested
      );
    });

    it("should not allow users other than the reviewer", async () => {
      const { author, reviewer, document } = await buildReviewSetup();
      await requestReview(author, document.id, reviewer.id);

      const res = await server.post("/api/documents.request_changes", author, {
        body: { id: document.id },
      });
      expect(res.status).toEqual(403);
    });
  });

  it("should hide review fields when the workflow is disabled", async () => {
    const { team, author, reviewer, document } = await buildReviewSetup();
    await requestReview(author, document.id, reviewer.id);
    team.setPreference(TeamPreference.ReviewWorkflow, false);
    await team.save();

    const res = await server.post("/api/documents.info", author, {
      body: { id: document.id },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.reviewStatus).toBeUndefined();
    expect(body.data.reviewerId).toBeUndefined();
  });

  it("should restore review fields when the workflow is re-enabled", async () => {
    const { team, author, reviewer, document } = await buildReviewSetup();
    await requestReview(author, document.id, reviewer.id);
    team.setPreference(TeamPreference.ReviewWorkflow, false);
    await team.save();
    team.setPreference(TeamPreference.ReviewWorkflow, true);
    await team.save();

    const res = await server.post("/api/documents.info", author, {
      body: { id: document.id },
    });
    const body = await res.json();
    expect(res.status).toEqual(200);
    expect(body.data.reviewStatus).toEqual(DocumentReviewStatus.InReview);
    expect(body.data.reviewerId).toEqual(reviewer.id);
  });
});
