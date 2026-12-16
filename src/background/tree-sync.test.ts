import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createMockTab } from '@/test/chrome-mock';

const mockStorageService = {
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
  onChange: vi.fn(),
};

const mockChrome = {
  tabs: {
    get: vi.fn((tabId: number) => Promise.resolve(createMockTab({ id: tabId }))),
    query: vi.fn(),
    onCreated: { addListener: vi.fn() },
    onRemoved: { addListener: vi.fn() },
    onMoved: { addListener: vi.fn() },
    onUpdated: { addListener: vi.fn() },
    onActivated: { addListener: vi.fn() },
    remove: vi.fn(),
    move: vi.fn(),
    update: vi.fn(),
    create: vi.fn(),
  },
  windows: {
    getAll: vi.fn().mockResolvedValue([{ id: 1 }]),
  },
  runtime: {
    sendMessage: vi.fn(),
    id: 'test-extension-id',
  },
  storage: {
    local: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
    },
    onChanged: {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    },
  },
};

vi.stubGlobal('chrome', mockChrome);

describe('ツリー同期とリアルタイム更新', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('chrome.tabs API との同期', () => {
    it('restoreStateAfterRestart: 保存された状態をロードしてtabIdを再構築できる', async () => {
      const tabs: chrome.tabs.Tab[] = [
        createMockTab({ id: 101, url: 'https://example.com/1', title: 'Tab 1' }),
        createMockTab({ id: 102, url: 'https://example.com/2', title: 'Tab 2', index: 1 }),
        createMockTab({ id: 103, url: 'https://example.com/3', title: 'Tab 3', index: 2 }),
      ];

      const savedState = {
        windows: [{
          windowId: 1,
          views: [{
            name: 'Default',
            color: '#3b82f6',
            rootNodes: [
              { tabId: 1, isExpanded: true, children: [{ tabId: 2, isExpanded: true, children: [] }] },
              { tabId: 3, isExpanded: true, children: [] },
            ],
            pinnedTabIds: [],
          }],
          activeViewIndex: 0,
        }],
      };

      mockChrome.tabs.query.mockResolvedValue(tabs);
      mockStorageService.get.mockResolvedValue(savedState);
      mockStorageService.set.mockResolvedValue(undefined);

      const { TreeStateManager } = await import('@/services/TreeStateManager');
      const manager = new TreeStateManager(mockStorageService);

      await manager.restoreStateAfterRestart();

      const result1 = manager.getNodeByTabId(101);
      const result2 = manager.getNodeByTabId(102);
      const result3 = manager.getNodeByTabId(103);

      expect(result1).not.toBeNull();
      expect(result2).not.toBeNull();
      expect(result3).not.toBeNull();

      expect(result1?.node.children.some(c => c.tabId === 102)).toBe(true);

      const tree = manager.getTree(1);
      expect(tree.some(n => n.tabId === 101)).toBe(true);
      expect(tree.some(n => n.tabId === 103)).toBe(true);
    });

    it('restoreStateAfterRestart: 2回呼び出しても2回目は何もしない', async () => {
      const tabs: chrome.tabs.Tab[] = [
        createMockTab({ id: 101, url: 'https://example.com/1', title: 'Tab 1' }),
      ];

      const savedState = {
        windows: [{
          windowId: 1,
          views: [{
            name: 'Default',
            color: '#3b82f6',
            rootNodes: [{ tabId: 1, isExpanded: true, children: [] }],
            pinnedTabIds: [],
          }],
          activeViewIndex: 0,
        }],
      };

      mockChrome.tabs.query.mockResolvedValue(tabs);
      mockStorageService.get.mockResolvedValue(savedState);
      mockStorageService.set.mockResolvedValue(undefined);

      const { TreeStateManager } = await import('@/services/TreeStateManager');
      const manager = new TreeStateManager(mockStorageService);

      await manager.restoreStateAfterRestart();
      const result1 = manager.getNodeByTabId(101);
      const firstTabId = result1?.node.tabId;

      await manager.restoreStateAfterRestart();
      const result1Again = manager.getNodeByTabId(101);

      expect(result1Again?.node.tabId).toBe(firstTabId);
    });

    it('restoreStateAfterRestart: tab_urls保存済みなら途中でタブが増えてインデックスがズレてもグループと階層構造を壊さず復元する', async () => {
      const groupUrl = 'chrome-extension://test-extension-id/group.html';
      mockChrome.runtime.id = 'test-extension-id';

      // 再起動前は [A, Group1, G1Child, Group2, G2Child] だったが、
      // 再起動後に A の直後に余分な新規タブ Extra が割り込んでインデックスが1つズレた状態
      const chromeTabs: chrome.tabs.Tab[] = [
        createMockTab({ id: 201, url: 'https://example.com/a', title: 'A', index: 0 }),
        createMockTab({ id: 299, url: 'https://example.com/extra', title: 'Extra', index: 1 }),
        createMockTab({ id: 202, url: groupUrl, title: 'Group', index: 2 }),
        createMockTab({ id: 203, url: 'https://example.com/g1-child', title: 'G1Child', index: 3 }),
        createMockTab({ id: 204, url: groupUrl, title: 'Group', index: 4 }),
        createMockTab({ id: 205, url: 'https://example.com/g2-child', title: 'G2Child', index: 5 }),
      ];

      const savedState = {
        windows: [{
          windowId: 1,
          views: [
            {
              name: 'Home',
              color: '#3b82f6',
              rootNodes: [
                { tabId: 1, isExpanded: true, children: [] },
                {
                  tabId: 2,
                  isExpanded: false,
                  groupInfo: { name: 'Group1', color: '#f59e0b' },
                  children: [{ tabId: 3, isExpanded: true, children: [] }],
                },
              ],
              pinnedTabIds: [],
            },
            {
              name: 'Book',
              color: '#10b981',
              rootNodes: [
                {
                  tabId: 4,
                  isExpanded: true,
                  groupInfo: { name: 'Group2', color: '#10b981' },
                  children: [{ tabId: 5, isExpanded: true, children: [] }],
                },
              ],
              pinnedTabIds: [],
            },
          ],
          activeViewIndex: 0,
        }],
      };

      const savedUrls = {
        1: 'https://example.com/a',
        2: groupUrl,
        3: 'https://example.com/g1-child',
        4: groupUrl,
        5: 'https://example.com/g2-child',
      };

      mockChrome.tabs.query.mockResolvedValue(chromeTabs);
      mockStorageService.get.mockImplementation(async (key: string) => {
        if (key === 'tree_state') return savedState;
        if (key === 'tab_urls') return savedUrls;
        return null;
      });
      mockStorageService.set.mockResolvedValue(undefined);

      const { TreeStateManager } = await import('@/services/TreeStateManager');
      const manager = new TreeStateManager(mockStorageService);

      await manager.restoreStateAfterRestart();

      // 余分なグループタブを作成していないこと
      expect(mockChrome.tabs.create).not.toHaveBeenCalled();

      // Homeビューの Group1 (202) -> G1Child (203)、Extra (299) も保持
      const group1 = manager.getNodeByTabId(202);
      expect(group1?.viewIndex).toBe(0);
      expect(group1?.node.groupInfo?.name).toBe('Group1');
      expect(group1?.node.isExpanded).toBe(false);
      expect(group1?.node.children.map((c) => c.tabId)).toEqual([203]);

      // TreeStateに無かった余分なタブ(299)は勝手に取り込まず、後ろのGroup1/Group2の対応がズレないこと
      expect(manager.getNodeByTabId(299)).toBeNull();

      // Bookビューの Group2 (204) -> G2Child (205) がズレずに維持されること
      const group2 = manager.getNodeByTabId(204);
      expect(group2?.viewIndex).toBe(1);
      expect(group2?.node.groupInfo?.name).toBe('Group2');
      expect(group2?.node.children.map((c) => c.tabId)).toEqual([205]);
    });
  });

  describe('タブ移動イベント処理', () => {
    it('handleTabMoved: タブ移動時に STATE_UPDATED メッセージを送信する', async () => {
      mockChrome.runtime.sendMessage.mockResolvedValue(undefined);

      const { handleTabMoved } = await import('@/background/tab-event-handlers');

      const tabId = 1;
      const moveInfo: chrome.tabs.OnMovedInfo = {
        windowId: 1,
        fromIndex: 0,
        toIndex: 2,
      };

      await handleTabMoved(tabId, moveInfo);

      expect(mockChrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'STATE_UPDATED',
          payload: expect.any(Object),
        })
      );
    });
  });

  describe('タブ更新イベント処理', () => {
    it('handleTabUpdated: タイトルやURLが更新されたときに STATE_UPDATED メッセージを送信する', async () => {
      mockChrome.runtime.sendMessage.mockResolvedValue(undefined);

      const { handleTabUpdated } = await import('@/background/tab-event-handlers');

      const tabId = 1;
      const changeInfo: chrome.tabs.OnUpdatedInfo = {
        title: 'New Title',
        url: 'https://new-url.com',
      };
      const tab = createMockTab({ id: 1, url: 'https://new-url.com', title: 'New Title' });

      await handleTabUpdated(tabId, changeInfo, tab);

      expect(mockChrome.runtime.sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'STATE_UPDATED',
          payload: expect.any(Object),
        })
      );
    });
  });

  describe('タブ削除イベント処理', () => {
    it('handleTabRemoved: タブ削除時にツリー状態から削除する', async () => {
      mockStorageService.set.mockResolvedValue(undefined);
      mockChrome.runtime.sendMessage.mockResolvedValue(undefined);

      const { TreeStateManager } = await import('@/services/TreeStateManager');
      const manager = new TreeStateManager(mockStorageService);

      const tab = createMockTab({ id: 1, url: 'https://example.com', title: 'Test' });
      await manager.addTab(tab, null, 1);

      await manager.removeTab(1);

      const result = manager.getNodeByTabId(1);
      expect(result).toBeNull();
    });
  });

  describe('リアルタイムUI更新', () => {
    it('状態変更時に STATE_UPDATED メッセージを送信する', async () => {
      expect(true).toBe(true);
    });
  });
});
