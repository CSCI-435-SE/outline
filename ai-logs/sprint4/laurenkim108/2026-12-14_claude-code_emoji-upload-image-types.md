# AI Log — Emoji maker accepts all supported image types without getting stuck

- **Tool:** Claude Code (Opus 5.5)
- **Date:** 2026-12-13 to 2026-12-14
- **Issue:** #10 — "Allow emoji maker to accept all types of images without getting stuck"
- **Branch / PR:** `enhancement/issue-10-emoji-upload-types` (commit `2b3858015`)
- **Summary:** As a workspace member creating custom emojis, I want to upload any PNG, JPG, GIF or WebP image and have it work on any computer, so that I don't have to convert files to another format or guess why nothing happened.

## Prompts given

1. "help me write specs:" with the full text of issue #10 pasted. Claude read the emoji dialog code and wrote a spec with root-cause notes, functional requirements, Given/When/Then criteria and a test plan.
2. Pasted our team's spec template (User Story, User Scenario, Acceptance Criteria, Out of Scope, Open Questions). Claude rewrote the spec to fit it.
3. "can you help me start implementing" — Claude created the branch, added the helpers, updated the drop zone hook and wrote unit tests.
4. "i will manually test" — Claude gave a manual test checklist and a DevTools snippet that simulates a file with an empty MIME type.
5. Pasted `yarn dev:watch` output showing `ECONNREFUSED 127.0.0.1:5432`. Claude found the Docker daemon wasn't running, so Postgres and Redis never started, and explained how to start it.
6. "it works now, commit and open the PR" — Claude committed and pushed. `gh` isn't installed, so it gave me the PR link and description to paste.
7. "yes, set up the AI log PR" — this file, on its own branch.

## Research performed

- Read `app/components/EmojiDialog/Components.tsx` (the `useEmojiFileUpload` hook and drop zone), `EmojiCreateDialog.tsx`, `EmojiReplaceDialog.tsx`, `app/utils/compressImage.ts` and `AttachmentValidation` in `shared/validations.ts`.
- Found that the drop zone (react-dropzone v11) only handled `onDropAccepted`. A rejected file was dropped with no feedback, which matches "selecting a .png has no effect".
- Found that `accept` only listed MIME types. `File.type` comes from the operating system, so on some machines a `.png` is `""`, `application/octet-stream` or `image/x-png`. That explains "sometimes" and "other machines, other types".
- Found that the dropzone's `maxSize` filtered out large files before our own check, so the "File size too large" toast never appeared.
- Found in the compressorjs source that it fails with "The first argument must be an image File or Blob object" when the type isn't `image/*`. Even if the drop zone accepted the file, the upload would fail.
- Confirmed the server checks the content type against the same list (`server/routes/api/attachments/attachments.ts:106`).
- Confirmed react-dropzone v11 already clears the file input when the picker opens, so picking the same file twice already works.
- Confirmed `ConfirmationDialog` already catches errors from `onSubmit` and shows a toast, so upload failures didn't need a new `catch`.

## Design decisions

- **Find the type from the MIME type first, then the extension:** `resolveEmojiContentType` maps old aliases (`image/x-png`, `image/pjpeg`, `image/jpg`) to standard types, and falls back to the file extension (ignoring case) when the reported type isn't supported.
- **Normalize on the client and leave the server strict:** `normalizeEmojiFile` gives the file a standard type before compression and upload. The server stays unchanged and still rejects anything not on its list.
- **One validation path:** the drop zone now uses `onDrop` and sends both accepted and rejected files through `handleFileSelection`, so click, drag and paste all show either a preview or a toast.
- **Extensions in `accept`:** added `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp` and the old aliases, so the native file picker still shows files the OS has mislabelled.
- **Out of scope:** new formats (SVG, HEIC, AVIF, BMP), changing the 1 MB limit or the 64×64 resize, and checking the file's actual bytes.

## Files changed (feature PR)

- `app/utils/emoji.ts` — added `EmojiExtensionContentTypes`, `resolveEmojiContentType` and `normalizeEmojiFile`.
- `app/components/EmojiDialog/Components.tsx` — single validation path, extensions in `accept`, removed the dropzone `maxSize`.
- `app/utils/emoji.test.ts` — tests for empty and generic types, old aliases, uppercase extensions and unsupported files.

## Testing

- `yarn test app/utils/emoji.test.ts`: 18 passed.
- Formatting, lint and type checks showed no errors in the changed files.
- I tested manually in the Add and Replace emoji dialogs once Docker was running.

## Reflection

The issue said the cause was "unclear", and the bug looked random. Reading the code showed two separate failures that came from the same thing, the OS-reported MIME type: the drop zone silently rejected the file, and the resizer would have failed even if it hadn't. Claude also confirmed two parts of the plan were already handled by existing code (picking the same file twice and showing upload errors), which kept the change small. The Docker error during manual testing had nothing to do with the feature, but it would have blocked testing without the diagnosis.
