import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WindowState } from '@/types';
import { ChromeTabSynchronizer } from './ChromeTabSynchronizer';
import { createMockTab } from '@/test/chrome-mock';

/**
 * chrome.tabs.move / query / update の挙動を忠実にシミュレートするインメモリChromeタブモック
 */
function createStatefulChromeMock(initialTabs: Array<{ id: number; pinned?: boolean }>) {
  let tabs = initialTabs.map((t, index) =>
    createMockTab({ id: t.id, windowId: 1, index, pinned: Boolean(t.pinned) })
  );

  const reindex = () => {
    tabs = tabs.map((t, index) => ({ ...t, index }));
  };

  const move = vi.fn(async (tabId: number, moveProperties: chrome.tabs.MoveProperties) => {
    const fromIdx = tabs.findIndex((t) => t.id === tabId);
    if (fromIdx === -1) return undefined;
    const [tab] = tabs.splice(fromIdx, 1);
    const toIdx = Math.max(0, Math.min(tabs.length, moveProperties.index));
    tabs.splice(toIdx, 0, tab);
    reindex();
    return tabs[toIdx];
  });

  const query = vi.fn(async () => tabs.map((t) => ({ ...t })));
  const update = vi.fn(async (tabId: number, props: chrome.tabs.UpdateProperties) => {
    const tab = tabs.find((t) => t.id === tabId);
    if (tab && props.pinned !== undefined) {
      tab.pinned = props.pinned;
    }
    return tab;
  });

  vi.stubGlobal('chrome', {
    tabs: { query, move, update },
    windows: { getAll: vi.fn(async () => [{ id: 1 }]), remove: vi.fn() },
  });

  return {
    getTabOrder: () => tabs.map((t) => t.id!),
    move,
    query,
  };
}

function makeWindowState(nonPinnedIds: number[], pinnedIds: number[] = []): WindowState {
  return {
    windowId: 1,
    activeViewIndex: 0,
    views: [
      {
        name: 'Home',
        color: '#3B82F6',
        pinnedTabIds: pinnedIds,
        rootNodes: nonPinnedIds.map((tabId) => ({
          tabId,
          isExpanded: true,
          children: [],
        })),
      },
    ],
  };
}

describe('ChromeTabSynchronizer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('前方ブロックを後方へ移動してもジッパー状(1つ飛ばし)にならず目標順序と完全一致する', async () => {
    // 初期: [A, B, C, X0, X1, X2] -> 目標: [X0, X1, X2, A, B, C]
    const mock = createStatefulChromeMock([
      { id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }, { id: 6 },
    ]);
    const windowState = makeWindowState([4, 5, 6, 1, 2, 3]);
    const sync = new ChromeTabSynchronizer(() => windowState);

    await sync.sync(1);

    expect(mock.getTabOrder()).toEqual([4, 5, 6, 1, 2, 3]);
    // 最小移動回数（3回）で完了すること
    expect(mock.move).toHaveBeenCalledTimes(3);
  });

  it('大規模ブロック（18タブ同士）の入れ替えでもジッパー破壊が起きない', async () => {
    const groupA = Array.from({ length: 18 }, (_, i) => 100 + i);
    const groupB = Array.from({ length: 18 }, (_, i) => 200 + i);
    const mock = createStatefulChromeMock([...groupA, ...groupB].map((id) => ({ id })));
    const targetOrder = [...groupB, ...groupA];
    const windowState = makeWindowState(targetOrder);
    const sync = new ChromeTabSynchronizer(() => windowState);

    await sync.sync(1);

    expect(mock.getTabOrder()).toEqual(targetOrder);
  });

  it('ジッパー状に壊れたタブ列を目標順序へ正確に修復できる', async () => {
    // [X0, A, X1, B, X2, C] -> [X0, X1, X2, A, B, C]
    const mock = createStatefulChromeMock([
      { id: 10, pinned: true },
      { id: 4 }, { id: 1 }, { id: 5 }, { id: 2 }, { id: 6 }, { id: 3 },
    ]);
    const windowState = makeWindowState([4, 5, 6, 1, 2, 3], [10]);
    const sync = new ChromeTabSynchronizer(() => windowState);

    await sync.sync(1);

    expect(mock.getTabOrder()).toEqual([10, 4, 5, 6, 1, 2, 3]);
  });

  it('任意の順列（50パターン）から目標順序へ常に完全一致するよう同期できる', async () => {
    const target = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    let seed = 42;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let trial = 0; trial < 50; trial++) {
      const shuffled = [...target];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(nextRand() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }

      const mock = createStatefulChromeMock([
        { id: 99, pinned: true },
        ...shuffled.map((id) => ({ id })),
      ]);
      const windowState = makeWindowState(target, [99]);
      const sync = new ChromeTabSynchronizer(() => windowState);

      await sync.sync(1);

      expect(mock.getTabOrder()).toEqual([99, ...target]);
    }
  });
});
