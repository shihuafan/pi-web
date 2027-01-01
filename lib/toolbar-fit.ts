// Both bars contain viewport-positioned popovers. On older Safari an inline-size
// container would make those fixed popovers relative to the bar instead. Only
// change the labels, never the measured width or the controls' focus.
function hideLabelsBelow(width: number) {
  return (bar: HTMLDivElement | null) => {
    if (!bar) return;
    const observer = new ResizeObserver(([entry]) => {
      bar.toggleAttribute("data-icons-only", entry.contentRect.width < width);
    });
    observer.observe(bar);
    return () => {
      observer.disconnect();
      // The same bar stays mounted when a phone takes over with its More menu.
      bar.removeAttribute("data-icons-only");
    };
  };
}

export const fitChatToolbar = hideLabelsBelow(680);
export const fitComposerControls = hideLabelsBelow(510);
