/**
 * スナップショットの作成・復元要求の処理
 */
import { treeStateManager, snapshotManager, tabUrlPersistence } from '../background-services';
import { restoringTabIds, snapshotRestoreState } from '../pending-state';
import { ignoreMissingTabOrWindow } from '@/utils/chrome-errors';
import { trackHandler } from '../handler-tracking';
import { isSidePanelUrl } from '@/utils/extension-urls';
import {
  buildViewsFromSnapshotInPlace,
  type SnapshotTabInput,
  type SnapshotViewInput,
} from '@/services/snapshot-inplace-matcher';

export async function handleCreateSnapshot(): Promise<void> {
  await snapshotManager.createManualSnapshot();
}

/**
 * 複数のタブをバッチ処理で休止状態にする
 * アクティブタブは自動的にスキップされる
 */
async function discardTabsInBatches(
  tabIds: number[],
  batchSize: number = 10,
  delayMs: number = 50
): Promise<void> {
  for (let i = 0; i < tabIds.length; i += batchSize) {
    const batch = tabIds.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (tabId) => {
        const tab = await ignoreMissingTabOrWindow(chrome.tabs.get(tabId));
        if (tab && !tab.active && tab.status === 'complete') {
          await ignoreMissingTabOrWindow(chrome.tabs.discard(tabId));
        }
      })
    );
    if (i + batchSize < tabIds.length) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export async function handleRestoreSnapshot(jsonData: string, closeCurrentTabs: boolean): Promise<void> {
  snapshotRestoreState.inProgress = true;
  const indexToNewTabId = new Map<number, number>();
  try {
    const parsed = JSON.parse(jsonData);
    const snapshotTabs: Array<{
      index: number;
      url: string;
      title: string;
      parentIndex: number | null;
      viewId: string;
      isExpanded: boolean;
      pinned: boolean;
      windowIndex?: number;
    }> = parsed.data.tabs;
    const snapshotViews: Array<{
      id: string;
      name: string;
      color: string;
    }> = parsed.data.views;

    if (snapshotTabs.length === 0) {
      return;
    }

    const existingTabs = await chrome.tabs.query({});
    const existingTabIds = existingTabs
      .filter((t) => !isSidePanelUrl(t.url))
      .map((t) => t.id)
      .filter((id): id is number => id !== undefined);

    const sortedTabs = [...snapshotTabs].sort((a, b) => {
      if (a.parentIndex === null && b.parentIndex !== null) return -1;
      if (a.parentIndex !== null && b.parentIndex === null) return 1;
      return a.index - b.index;
    });

    const indexToSnapshot = new Map<number, typeof sortedTabs[0]>();

    for (const tabSnapshot of sortedTabs) {
      indexToSnapshot.set(tabSnapshot.index, tabSnapshot);
    }

    const windowIndexSet = new Set<number>();
    for (const tabSnapshot of sortedTabs) {
      windowIndexSet.add(tabSnapshot.windowIndex ?? 0);
    }
    const windowIndices = Array.from(windowIndexSet).sort((a, b) => a - b);

    const windowIndexToNewWindowId = new Map<number, number>();
    const blankTabsToRemove: number[] = [];

    for (const windowIndex of windowIndices) {
      try {
        const newWindow = await chrome.windows.create({});
        if (newWindow && newWindow.id !== undefined) {
          windowIndexToNewWindowId.set(windowIndex, newWindow.id);
          if (newWindow.tabs && newWindow.tabs.length > 0) {
            const blankTabId = newWindow.tabs[0].id;
            if (blankTabId !== undefined) {
              blankTabsToRemove.push(blankTabId);
            }
          }
        }
      } catch (error) {
        console.error('Failed to create window for windowIndex:', windowIndex, error);
      }
    }

    for (const tabSnapshot of sortedTabs) {
      try {
        const windowIndex = tabSnapshot.windowIndex ?? 0;
        const targetWindowId = windowIndexToNewWindowId.get(windowIndex);

        const newTab = await chrome.tabs.create({
          url: tabSnapshot.url,
          active: false,
          pinned: tabSnapshot.pinned,
          windowId: targetWindowId,
        });

        if (newTab.id !== undefined) {
          indexToNewTabId.set(tabSnapshot.index, newTab.id);
          restoringTabIds.add(newTab.id);
        }
      } catch (error) {
        console.error('Failed to create tab:', tabSnapshot.url, error);
      }
    }

    for (const blankTabId of blankTabsToRemove) {
      await ignoreMissingTabOrWindow(chrome.tabs.remove(blankTabId));
    }

    await treeStateManager.restoreTreeStateFromSnapshot(
      snapshotViews,
      indexToNewTabId,
      indexToSnapshot,
      closeCurrentTabs,
      windowIndexToNewWindowId
    );

    if (closeCurrentTabs) {
      for (const existingTabId of existingTabIds) {
        await ignoreMissingTabOrWindow(chrome.tabs.remove(existingTabId));
      }
    }

  } finally {
    restoringTabIds.clear();
    snapshotRestoreState.inProgress = false;
  }

  treeStateManager.notifyStateChanged();

  // 作成したタブを休止状態にする（メモリ節約）。応答を待たせないため完了は待たない
  trackHandler(() => discardTabsInBatches(Array.from(indexToNewTabId.values()))).catch((error: unknown) => {
    console.error('[handleRestoreSnapshot] Failed to discard restored tabs:', error);
  });
}

/**
 * 現在開いているタブを閉じずに、スナップショットの階層構造・ビュー・ピン留めをURL照合で適用する
 */
export async function handleApplySnapshotToCurrentTabs(
  jsonData: string
): Promise<{ matchedCount: number; unmatchedCurrentCount: number }> {
  const parsed = JSON.parse(jsonData);
  const snapshotTabs: SnapshotTabInput[] = parsed?.data?.tabs ?? [];
  const snapshotViews: SnapshotViewInput[] = parsed?.data?.views ?? [];

  if (snapshotTabs.length === 0) {
    return { matchedCount: 0, unmatchedCurrentCount: 0 };
  }

  snapshotRestoreState.inProgress = true;
  let totalMatched = 0;
  let totalUnmatched = 0;

  try {
    const normalWindows = await chrome.windows.getAll({ windowTypes: ['normal'] });
    const targetWindowIds = normalWindows
      .map((w) => w.id)
      .filter((id): id is number => id !== undefined)
      .sort((a, b) => a - b);

    if (targetWindowIds.length === 0) {
      return { matchedCount: 0, unmatchedCurrentCount: 0 };
    }

    const tabsByWindowIndex = new Map<number, SnapshotTabInput[]>();
    for (const tab of snapshotTabs) {
      const wIdx = tab.windowIndex ?? 0;
      const list = tabsByWindowIndex.get(wIdx);
      if (list) list.push(tab);
      else tabsByWindowIndex.set(wIdx, [tab]);
    }
    const sortedWindowIndices = Array.from(tabsByWindowIndex.keys()).sort((a, b) => a - b);

    const groupTabUrl = `chrome-extension://${chrome.runtime.id}/group.html`;

    for (let i = 0; i < sortedWindowIndices.length && i < targetWindowIds.length; i++) {
      const snapWindowIndex = sortedWindowIndices[i];
      const windowId = targetWindowIds[i];
      const windowSnapTabs = tabsByWindowIndex.get(snapWindowIndex) ?? [];

      const snapshotGroupCount = windowSnapTabs.filter((t) => !t.pinned && Boolean(t.groupInfo)).length;
      let chromeTabs = await chrome.tabs.query({ windowId });
      const currentGroupCount = chromeTabs.filter((t) => {
        const url = t.url || t.pendingUrl || '';
        return !t.pinned && url.startsWith(groupTabUrl);
      }).length;

      if (snapshotGroupCount > currentGroupCount) {
        const missingCount = snapshotGroupCount - currentGroupCount;
        for (let k = 0; k < missingCount; k++) {
          const created = await ignoreMissingTabOrWindow(
            chrome.tabs.create({ url: groupTabUrl, windowId, active: false })
          );
          if (created?.id !== undefined) {
            restoringTabIds.add(created.id);
          }
        }
        chromeTabs = await chrome.tabs.query({ windowId });
      }

      const currentTabInputs = chromeTabs
        .filter((t): t is chrome.tabs.Tab & { id: number } => {
          const url = t.url || t.pendingUrl || '';
          return t.id !== undefined && !isSidePanelUrl(url);
        })
        .map((t) => ({
          tabId: t.id,
          url: t.url || t.pendingUrl || '',
          pinned: Boolean(t.pinned),
          index: t.index ?? 0,
        }));

      const windowViews =
        sortedWindowIndices.length === 1
          ? snapshotViews
          : snapshotViews.filter((v) => windowSnapTabs.some((t) => t.viewId === v.id));

      const result = buildViewsFromSnapshotInPlace(windowViews, windowSnapTabs, currentTabInputs);
      totalMatched += result.matchedCount;
      totalUnmatched += result.unmatchedCurrentCount;

      await treeStateManager.applySnapshotToExistingWindow(windowId, result.views);
      await treeStateManager.syncTreeStateToChromeTabs(windowId);
    }
  } finally {
    restoringTabIds.clear();
    snapshotRestoreState.inProgress = false;
  }

  const allTabs = await chrome.tabs.query({});
  await tabUrlPersistence.syncFromChromeTabs(allTabs);

  treeStateManager.notifyStateChanged();
  return { matchedCount: totalMatched, unmatchedCurrentCount: totalUnmatched };
}
