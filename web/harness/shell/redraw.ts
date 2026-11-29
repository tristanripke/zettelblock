// The fake Shell asks the side panel of the page to draw again through these hooks. The panel sets them when it
// starts. Until then they do nothing.
const none = () => undefined;

export const redraw = {
  /** The tab buttons of the panel. */
  tabs: none as () => void,
  /** The "View as" switch of the panel. */
  viewAs: none as () => void,
  /** The list of design decisions with their current values. */
  decisions: none as () => void,
  /** The swatches and theme tiles, after a new palette or theme. */
  palette: none as () => void,
  /** The line with the spell checker's languages and words. */
  spell: none as () => void,
  /** The width slider. */
  width: none as () => void,
  /** The lines with the window UI state as the page sees it. */
  shellPanel: none as () => void,
  /** The line with the What's new state. */
  whatsNew: none as () => void,
};
