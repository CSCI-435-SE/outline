import {
  generateEmojiNameFromFilename,
  normalizeEmojiFile,
  resolveEmojiContentType,
} from "./emoji";

describe("generateEmojiNameFromFilename", () => {
  test("should remove file extension", () => {
    expect(generateEmojiNameFromFilename("happy.png")).toBe("happy");
    expect(generateEmojiNameFromFilename("thinking_face.gif")).toBe(
      "thinking_face"
    );
  });

  test("should convert to lowercase", () => {
    expect(generateEmojiNameFromFilename("Happy.png")).toBe("happy");
    expect(generateEmojiNameFromFilename("PARTY_PARROT.gif")).toBe(
      "party_parrot"
    );
  });

  test("should replace spaces and dashes with underscores", () => {
    expect(generateEmojiNameFromFilename("party parrot.gif")).toBe(
      "party_parrot"
    );
    expect(generateEmojiNameFromFilename("very happy face.png")).toBe(
      "very_happy_face"
    );
  });

  test("should remove invalid characters", () => {
    expect(generateEmojiNameFromFilename("party-parrot.gif")).toBe(
      "party_parrot"
    );
    expect(generateEmojiNameFromFilename("happy!@#$%.png")).toBe("happy");
    expect(generateEmojiNameFromFilename("emoji(1).png")).toBe("emoji");
  });

  test("should remove numbers", () => {
    expect(generateEmojiNameFromFilename("emoji1.png")).toBe("emoji");
    expect(generateEmojiNameFromFilename("test123.gif")).toBe("test");
    expect(generateEmojiNameFromFilename("123emoji.png")).toBe("emoji");
    expect(generateEmojiNameFromFilename("emoji2023.png")).toBe("emoji");
  });

  test("should handle files from slackmojis.com format", () => {
    expect(generateEmojiNameFromFilename("party_parrot.gif")).toBe(
      "party_parrot"
    );
    expect(generateEmojiNameFromFilename("dumpster_fire.png")).toBe(
      "dumpster_fire"
    );
  });

  test("should remove leading and trailing underscores", () => {
    expect(generateEmojiNameFromFilename("_happy_.png")).toBe("happy");
    expect(generateEmojiNameFromFilename("___test___.gif")).toBe("test");
  });

  test("should collapse multiple underscores", () => {
    expect(generateEmojiNameFromFilename("party___parrot.gif")).toBe(
      "party_parrot"
    );
    expect(generateEmojiNameFromFilename("test__emoji.png")).toBe("test_emoji");
  });

  test("should handle complex filenames", () => {
    expect(generateEmojiNameFromFilename("Party Parrot (1).gif")).toBe(
      "party_parrot"
    );
    expect(generateEmojiNameFromFilename("dumpster-fire-2023.png")).toBe(
      "dumpster_fire"
    );
  });

  test("should handle edge cases", () => {
    expect(generateEmojiNameFromFilename("123.png")).toBe("");
    expect(generateEmojiNameFromFilename("_____.png")).toBe("");
    expect(generateEmojiNameFromFilename("a.png")).toBe("a");
  });
});

describe("resolveEmojiContentType", () => {
  test("should accept canonical MIME types", () => {
    expect(resolveEmojiContentType({ name: "a.png", type: "image/png" })).toBe(
      "image/png"
    );
    expect(
      resolveEmojiContentType({ name: "a.webp", type: "image/webp" })
    ).toBe("image/webp");
    expect(resolveEmojiContentType({ name: "a.gif", type: "image/gif" })).toBe(
      "image/gif"
    );
  });

  test("should canonicalize legacy MIME aliases", () => {
    expect(
      resolveEmojiContentType({ name: "a.png", type: "image/x-png" })
    ).toBe("image/png");
    expect(
      resolveEmojiContentType({ name: "a.jpg", type: "image/pjpeg" })
    ).toBe("image/jpeg");
    expect(resolveEmojiContentType({ name: "a.jpg", type: "image/jpg" })).toBe(
      "image/jpeg"
    );
  });

  test("should fall back to the extension when the MIME type is missing", () => {
    expect(resolveEmojiContentType({ name: "logo.png", type: "" })).toBe(
      "image/png"
    );
    expect(
      resolveEmojiContentType({
        name: "photo.jpeg",
        type: "application/octet-stream",
      })
    ).toBe("image/jpeg");
  });

  test("should match extensions case-insensitively", () => {
    expect(resolveEmojiContentType({ name: "LOGO.PNG", type: "" })).toBe(
      "image/png"
    );
    expect(resolveEmojiContentType({ name: "Photo.Jpg", type: "" })).toBe(
      "image/jpeg"
    );
  });

  test("should reject unsupported files", () => {
    expect(
      resolveEmojiContentType({ name: "a.svg", type: "image/svg+xml" })
    ).toBeUndefined();
    expect(
      resolveEmojiContentType({ name: "a.bmp", type: "image/bmp" })
    ).toBeUndefined();
    expect(
      resolveEmojiContentType({ name: "doc.pdf", type: "application/pdf" })
    ).toBeUndefined();
    expect(resolveEmojiContentType({ name: "png", type: "" })).toBeUndefined();
    expect(resolveEmojiContentType({ name: "a.", type: "" })).toBeUndefined();
  });
});

describe("normalizeEmojiFile", () => {
  test("should return the same file when the type is already canonical", () => {
    const file = new File(["x"], "a.png", { type: "image/png" });
    expect(normalizeEmojiFile(file)).toBe(file);
  });

  test("should re-type a file with a missing MIME type", () => {
    const file = new File(["x"], "logo.PNG", { type: "" });
    const result = normalizeEmojiFile(file);
    expect(result?.type).toBe("image/png");
    expect(result?.name).toBe("logo.PNG");
    expect(result?.size).toBe(file.size);
  });

  test("should return undefined for unsupported files", () => {
    const file = new File(["x"], "a.bmp", { type: "image/bmp" });
    expect(normalizeEmojiFile(file)).toBeUndefined();
  });
});
