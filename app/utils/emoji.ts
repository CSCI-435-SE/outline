import { AttachmentValidation } from "@shared/validations";

/**
 * Maps supported emoji file extensions to their canonical MIME type.
 */
export const EmojiExtensionContentTypes: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * Determines the canonical content type for an emoji image file. The
 * browser-reported MIME type depends on the operating system and is not
 * always reliable (it may be empty, "application/octet-stream" or a legacy
 * alias), so the file extension is used as a fallback.
 *
 * @param file an object with the file's name and browser-reported type.
 * @returns the canonical content type, or undefined if the file is not a
 * supported emoji image.
 */
export function resolveEmojiContentType(file: {
  name: string;
  type: string;
}): string | undefined {
  const reported = file.type.trim().toLowerCase();
  const canonical = ContentTypeAliases[reported] ?? reported;

  if (canonical && AttachmentValidation.emojiContentTypes.includes(canonical)) {
    return canonical;
  }

  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!file.name.includes(".") || !extension) {
    return undefined;
  }

  return EmojiExtensionContentTypes[extension];
}

/**
 * Returns a copy of the given file with a canonical image content type so it
 * can be compressed and passes server-side content type validation.
 *
 * @param file the selected file.
 * @returns the original file if its type is already canonical, a re-typed
 * copy if it can be resolved, or undefined if the file is not supported.
 */
export function normalizeEmojiFile(file: File): File | undefined {
  const contentType = resolveEmojiContentType(file);
  if (!contentType) {
    return undefined;
  }

  if (file.type === contentType) {
    return file;
  }

  return new File([file], file.name, {
    type: contentType,
    lastModified: file.lastModified,
  });
}

/**
 * Converts an emoji character to a data URL that can be used as an image
 * source.
 *
 * @param text the emoji character to convert.
 * @returns a data URL containing the emoji rendered as an SVG.
 */
export function emojiToUrl(text: string) {
  return `data:image/svg+xml;data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>${text}</text></svg>`;
}

/**
 * Generates a valid emoji name from a filename by:
 * - Removing file extension
 * - Converting to lowercase
 * - Replacing spaces and dashes with underscores
 * - Removing invalid characters (only allowing lowercase letters and underscores)
 * - Removing numbers
 * - Removing leading/trailing underscores
 *
 * @param filename the name of the file.
 * @returns a valid emoji name string.
 */
export function generateEmojiNameFromFilename(filename: string): string {
  // Remove file extension
  const nameWithoutExt = filename.replace(/\.[^.]+$/, "");

  // Convert to lowercase, replace spaces and dashes with underscores
  let name = nameWithoutExt
    .toLowerCase()
    .replace(/\s+/g, "_")
    .replace(/-+/g, "_");

  // Remove all characters that aren't lowercase letters or underscores (including numbers)
  name = name.replace(/[^a-z_]/g, "");

  // Remove leading/trailing underscores and collapse multiple underscores
  name = name.replace(/^_+|_+$/g, "").replace(/_+/g, "_");

  return name;
}

/**
 * Legacy or non-standard MIME types that some operating systems report,
 * mapped to their canonical equivalent.
 */
const ContentTypeAliases: Record<string, string> = {
  "image/x-png": "image/png",
  "image/pjpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
};
