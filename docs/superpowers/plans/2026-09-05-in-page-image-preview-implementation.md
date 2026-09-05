# In-Page Image Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace duplicate private-image navigation with an accessible in-page preview that reuses already-loaded image nodes.

**Architecture:** A small `image-preview.js` controller owns one global preview dialog and uses delegated clicks for both dynamic galleries. It temporarily reparents the selected `img` node into the dialog, restores it on switch/close, and never changes the image URL or cache policy.

**Tech Stack:** Vanilla ES modules, HTML `<dialog>`, CSS, Happy DOM, Vitest.

---

### Task 1: Specify preview behavior in a DOM test

**Files:**
- Create: `test/image-preview.dom.test.js`
- Read: `public/app.js`
- Read: `public/index.html`

- [ ] **Step 1: Write the failing test**

Create a Happy DOM fixture containing a two-image `.image-gallery` and a two-image `.status-image-grid`, load `app.js`, click a link, and assert:

```js
const firstImage = firstLink.querySelector("img");
firstLink.click();
expect(document.querySelector("#image-preview-dialog")?.open).toBe(true);
expect(document.querySelector("#image-preview-stage img")).toBe(firstImage);
expect(imageFetchCalls).toBe(0);
```

Add assertions for next/previous buttons, arrow keys, backdrop/close behavior, original-node restoration, focus restoration, and teacher gallery support.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm run test:dom -- --run test/image-preview.dom.test.js`

Expected: FAIL because `#image-preview-dialog` and preview handlers do not exist.

### Task 2: Implement the reusable preview controller

**Files:**
- Create: `public/image-preview.js`
- Modify: `public/app.js`
- Test: `test/image-preview.dom.test.js`

- [ ] **Step 1: Implement the minimal controller**

Export and install one controller:

```js
export function installImagePreview(root = document) {
  const dialog = root.querySelector("#image-preview-dialog");
  const stage = root.querySelector("#image-preview-stage");
  // Delegate gallery clicks, move the selected img into stage,
  // restore it before switching or closing, and expose destroy().
}
```

Recognize only `.gallery-image-link` and `.status-image-link` inside their matching gallery container. Maintain `{ links, index, image, marker, trigger }`; update the `第 N / M 张` label and navigation disabled state. Handle `ArrowLeft`, `ArrowRight`, close button, backdrop, native dialog close, and focus restoration.

- [ ] **Step 2: Wire the controller once**

Import `installImagePreview` in `public/app.js` and call it after the static DOM exists. Keep existing anchor `href` and `target` as progressive fallback.

- [ ] **Step 3: Run the focused test**

Run: `npm run test:dom -- --run test/image-preview.dom.test.js`

Expected: PASS with no image fetches caused by opening or switching.

- [ ] **Step 4: Commit**

```bash
git add public/image-preview.js public/app.js test/image-preview.dom.test.js
git commit -m "feat: preview loaded homework images in place"
```

### Task 3: Add responsive dialog markup and styling

**Files:**
- Modify: `public/index.html`
- Modify: `public/styles.css`
- Test: `test/image-preview.dom.test.js`

- [ ] **Step 1: Extend the failing DOM assertions**

Assert the preview has an accessible title, 44px-capable controls, status label, stage, previous, next, and close buttons.

- [ ] **Step 2: Run the focused test to verify the new assertions fail**

Run: `npm run test:dom -- --run test/image-preview.dom.test.js`

Expected: FAIL on missing markup/classes.

- [ ] **Step 3: Add the dialog**

Add a single `#image-preview-dialog` after the status dialog:

```html
<dialog id="image-preview-dialog" class="image-preview-dialog" aria-labelledby="image-preview-title">
  <header class="image-preview-head">
    <h3 id="image-preview-title">查看作业</h3>
    <span id="image-preview-position" aria-live="polite"></span>
    <button id="close-image-preview" type="button" aria-label="关闭图片预览">×</button>
  </header>
  <div id="image-preview-stage" class="image-preview-stage"></div>
  <nav class="image-preview-actions" aria-label="切换作业图片">
    <button id="previous-image" type="button">← 上一张</button>
    <button id="next-image" type="button">下一张 →</button>
  </nav>
</dialog>
```

Style it as a full-viewport dark top layer, use `object-fit: contain`, retain the navy/yellow paper aesthetic, and add a compact phone layout.

- [ ] **Step 4: Run focused and existing DOM tests**

Run: `npm run test:dom`

Expected: all DOM tests PASS.

- [ ] **Step 5: Commit**

```bash
git add public/index.html public/styles.css test/image-preview.dom.test.js
git commit -m "style: add responsive homework lightbox"
```

### Task 4: Verify and deploy the preview

**Files:**
- Verify only.

- [ ] **Step 1: Run full checks**

Run: `npm run test:all && npm run check && npm run check:cloudbase && git diff --check`

Expected: zero failures and exit code 0.

- [ ] **Step 2: Deploy through CloudBase**

Build and run `tcb deploy --env-id homeapp-d4gmpaq7289e0c8a8 --yes` with the existing server-side environment values preserved.

- [ ] **Step 3: Perform production smoke testing**

Log in with a temporary session, open student and teacher galleries at phone dimensions, confirm node reuse and no second `/api/submission-images/:id` request on click, then log out and remove temporary data.

