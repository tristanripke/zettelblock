// reportTabOrder (ui/store.ts) opens the window in which a tabState keeps the page's order, and closes it when the
// call ends, also when the call fails. Here no Shell has sent host, so tabOrder fails at once.
import { describe, expect, it } from 'vitest';
import { onTabState, reportTabOrder, ui } from '../src/ui/store';

const state = (activeTabId: string) => ({
  tabs: [
    { tabId: 'a', title: 'a.md' },
    { tabId: 'b', title: 'b.md' },
  ],
  activeTabId,
});

describe('reportTabOrder', () => {
  it('keeps the reported active tab while the call is open, and ends the window when the call fails', async () => {
    onTabState(state('a'));
    ui.tabs.activate('b');
    const call = reportTabOrder();
    // The call is still open: a tabState from before the Shell read the order keeps the page's active tab.
    onTabState(state('a'));
    expect(ui.tabs.activeTabId).toBe('b');
    await call;
    // The call failed, and the window is closed: the Shell's state applies as it is.
    onTabState(state('a'));
    expect(ui.tabs.activeTabId).toBe('a');
  });
});
