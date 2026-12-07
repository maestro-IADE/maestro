/**
 * No picture follows the pointer while something is dragged (docs/features/ui/drag-image.md): what is dragged shows
 * where it goes itself (cards slide aside, tabs and drop zones light up), so the browser's see-through copy of the
 * element is only a second, lagging image of it. One listener for the whole window, after the element's own; a drag
 * that draws its own small chip (the file tree's) says so with `keepDragImage`.
 */
const kept = new WeakSet<Event>();
const blank = new Image();
blank.src = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/** this drag carries a picture of its own (set with `setDragImage`): leave it */
export function keepDragImage(e: Event) {
  kept.add(e);
}

export function hideDragImages() {
  document.addEventListener("dragstart", (e) => {
    if (!kept.has(e)) e.dataTransfer?.setDragImage(blank, 0, 0);
  });
}
