const LINK_SELECTOR = ".gallery-image-link, .status-image-link";
const GALLERY_SELECTOR = ".image-gallery, .status-image-grid";

export function installImagePreview(root = document) {
  const dialog = root.querySelector("#image-preview-dialog");
  const stage = root.querySelector("#image-preview-stage");
  const position = root.querySelector("#image-preview-position");
  const previous = root.querySelector("#previous-image");
  const next = root.querySelector("#next-image");
  const closeButton = root.querySelector("#close-image-preview");
  if (!dialog || !stage || !position || !previous || !next || !closeButton) {
    return { destroy() {} };
  }

  let links = [];
  let index = 0;
  let currentImage = null;
  let marker = null;
  let trigger = null;

  function restoreImage() {
    if (!currentImage) return;
    if (marker?.isConnected) marker.replaceWith(currentImage);
    else currentImage.remove();
    currentImage = null;
    marker = null;
    stage.replaceChildren();
  }

  function updateControls() {
    position.textContent = `第 ${index + 1} / ${links.length} 张`;
    previous.disabled = index <= 0;
    next.disabled = index >= links.length - 1;
    const hasMultiple = links.length > 1;
    previous.hidden = !hasMultiple;
    next.hidden = !hasMultiple;
  }

  function showImage(nextIndex) {
    if (nextIndex < 0 || nextIndex >= links.length) return;
    restoreImage();
    index = nextIndex;
    const image = links[index]?.querySelector("img");
    if (!image) return;
    marker = root.createComment("homework image preview");
    image.replaceWith(marker);
    currentImage = image;
    stage.replaceChildren(image);
    updateControls();
  }

  function finishClose() {
    restoreImage();
    const returnTarget = trigger;
    links = [];
    trigger = null;
    returnTarget?.focus();
  }

  function closePreview() {
    if (dialog.open && typeof dialog.close === "function") dialog.close();
    else {
      dialog.removeAttribute("open");
      finishClose();
    }
  }

  function openPreview(link) {
    const gallery = link.closest(GALLERY_SELECTOR);
    if (!gallery) return;
    links = [...gallery.querySelectorAll(LINK_SELECTOR)].filter((item) => item.closest(GALLERY_SELECTOR) === gallery);
    index = links.indexOf(link);
    if (index < 0) return;
    trigger = link;
    showImage(index);
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    closeButton.focus();
  }

  function handleRootClick(event) {
    const link = event.target.closest?.(LINK_SELECTOR);
    if (!link || !root.contains(link)) return;
    event.preventDefault();
    openPreview(link);
  }

  function handleDialogClick(event) {
    if (event.target === dialog) closePreview();
  }

  function handleDialogKeydown(event) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      showImage(index - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      showImage(index + 1);
    }
  }

  function handleCancel(event) {
    event.preventDefault();
    closePreview();
  }

  root.addEventListener("click", handleRootClick);
  dialog.addEventListener("click", handleDialogClick);
  dialog.addEventListener("keydown", handleDialogKeydown);
  dialog.addEventListener("cancel", handleCancel);
  dialog.addEventListener("close", finishClose);
  previous.addEventListener("click", () => showImage(index - 1));
  next.addEventListener("click", () => showImage(index + 1));
  closeButton.addEventListener("click", closePreview);

  return {
    destroy() {
      restoreImage();
      root.removeEventListener("click", handleRootClick);
      dialog.removeEventListener("click", handleDialogClick);
      dialog.removeEventListener("keydown", handleDialogKeydown);
      dialog.removeEventListener("cancel", handleCancel);
      dialog.removeEventListener("close", finishClose);
    },
  };
}
