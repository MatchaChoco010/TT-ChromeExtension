import { describe, it, expect } from 'vitest';
import type { TabNode, ViewState } from '@/types';
import {
  buildViewsFromSnapshotInPlace,
  type CurrentChromeTabInput,
  type SnapshotTabInput,
  type SnapshotViewInput,
} from './snapshot-inplace-matcher';

function collectAllTabIds(views: ViewState[]): number[] {
  const ids: number[] = [];
  const walk = (nodes: TabNode[]) => {
    for (const n of nodes) {
      ids.push(n.tabId);
      walk(n.children);
    }
  };
  for (const v of views) {
    ids.push(...v.pinnedTabIds);
    walk(v.rootNodes);
  }
  return ids;
}

describe('buildViewsFromSnapshotInPlace', () => {
  const baseViews: SnapshotViewInput[] = [
    { id: 'Home', name: 'Home', color: '#3B82F6', icon: '🏠' },
    { id: 'Book', name: 'Book', color: '#10B981', icon: '📚' },
  ];

  it('インデックスがズレた複数の同一URLグループタブを含む階層構造とビューを正確に復元する', () => {
    const groupUrl = 'chrome-extension://ext-id/group.html';
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://pin1.example/', title: 'Pin1', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: true },
      { index: 1, url: 'https://pin2.example/', title: 'Pin2', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: true },
      { index: 2, url: 'https://home-root.example/', title: 'Root', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 3, url: groupUrl, title: 'Group', parentIndex: null, viewId: 'Home', isExpanded: false, pinned: false, groupInfo: { name: 'HomeGroup', color: '#f59e0b' } },
      { index: 4, url: 'https://home-child.example/', title: 'HomeChild', parentIndex: 3, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 5, url: groupUrl, title: 'Group', parentIndex: null, viewId: 'Book', isExpanded: true, pinned: false, groupInfo: { name: 'BookGroup', color: '#10b981' } },
      { index: 6, url: 'https://book-child.example/', title: 'BookChild', parentIndex: 5, viewId: 'Book', isExpanded: true, pinned: false },
    ];

    // Home途中に新規タブが2個割り込んでインデックスがズレた状態を再現
    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 10, url: 'https://pin1.example/', pinned: true, index: 0 },
      { tabId: 11, url: 'https://pin2.example/', pinned: true, index: 1 },
      { tabId: 100, url: 'https://home-root.example/', pinned: false, index: 2 },
      { tabId: 101, url: 'https://new-tab-a.example/', pinned: false, index: 3 },
      { tabId: 102, url: 'https://new-tab-b.example/', pinned: false, index: 4 },
      { tabId: 103, url: groupUrl, pinned: false, index: 5 },
      { tabId: 104, url: 'https://home-child.example/', pinned: false, index: 6 },
      { tabId: 105, url: groupUrl, pinned: false, index: 7 },
      { tabId: 106, url: 'https://book-child.example/', pinned: false, index: 8 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.matchedCount).toBe(7);
    expect(result.unmatchedCurrentCount).toBe(2);
    expect(result.views).toHaveLength(2);

    // Home ビュー: ピン留め2件、ルートに root -> new-tab-a -> new-tab-b -> HomeGroup(collapsed) -> HomeChild
    expect(result.views[0].pinnedTabIds).toEqual([10, 11]);
    expect(result.views[0].rootNodes.map((n) => n.tabId)).toEqual([100, 101, 102, 103]);
    expect(result.views[0].rootNodes[3].groupInfo).toEqual({ name: 'HomeGroup', color: '#f59e0b' });
    expect(result.views[0].rootNodes[3].isExpanded).toBe(false);
    expect(result.views[0].rootNodes[3].children.map((n) => n.tabId)).toEqual([104]);

    // Book ビュー: BookGroup -> BookChild
    expect(result.views[1].rootNodes.map((n) => n.tabId)).toEqual([105]);
    expect(result.views[1].rootNodes[0].groupInfo).toEqual({ name: 'BookGroup', color: '#10b981' });
    expect(result.views[1].rootNodes[0].children.map((n) => n.tabId)).toEqual([106]);

    const allIds = collectAllTabIds(result.views);
    expect(new Set(allIds)).toEqual(new Set(currentTabs.map((t) => t.tabId)));
    expect(allIds).toHaveLength(currentTabs.length);
  });

  it('手動で別位置へ移動されたタブもStage2の完全URL一致で元の階層へ戻す', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://a.example/', title: 'A', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 1, url: 'https://b.example/', title: 'B', parentIndex: 0, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 2, url: 'https://c.example/', title: 'C', parentIndex: null, viewId: 'Book', isExpanded: true, pinned: false },
    ];

    // B が末尾へ手動移動された状態
    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 1, url: 'https://a.example/', pinned: false, index: 0 },
      { tabId: 3, url: 'https://c.example/', pinned: false, index: 1 },
      { tabId: 2, url: 'https://b.example/', pinned: false, index: 2 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.matchedCount).toBe(3);
    expect(result.unmatchedCurrentCount).toBe(0);
    expect(result.views[0].rootNodes[0].tabId).toBe(1);
    expect(result.views[0].rootNodes[0].children.map((n) => n.tabId)).toEqual([2]);
    expect(result.views[1].rootNodes.map((n) => n.tabId)).toEqual([3]);
  });

  it('親タブが閉じられていた場合、子タブを元の相対順序を保って生存祖先へ繰り上げる', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://first.example/', title: 'First', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 1, url: 'https://closed-parent.example/', title: 'Closed', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 2, url: 'https://surviving-child.example/', title: 'Child', parentIndex: 1, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 3, url: 'https://last.example/', title: 'Last', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
    ];

    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 10, url: 'https://first.example/', pinned: false, index: 0 },
      { tabId: 20, url: 'https://surviving-child.example/', pinned: false, index: 1 },
      { tabId: 30, url: 'https://last.example/', pinned: false, index: 2 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.views[0].rootNodes.map((n) => n.tabId)).toEqual([10, 20, 30]);
  });

  it('クエリやパスが遷移したピン留め・通常タブをStage3の一意オリジン/パス照合で復元する', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'http://mini-ubuntu:8080/i/', title: 'RSS', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: true },
      { index: 1, url: 'https://webmention.io/mentions', title: 'WM', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: true },
      { index: 2, url: 'https://feeder.co/rss-feed-finder?url=a', title: 'Finder', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
    ];

    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 1, url: 'http://mini-ubuntu:8080/i/?c=subscription&a=feed', pinned: true, index: 0 },
      { tabId: 2, url: 'https://webmention.io/dashboard', pinned: true, index: 1 },
      { tabId: 3, url: 'https://feeder.co/rss-feed-finder?url=b', pinned: false, index: 2 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.matchedCount).toBe(3);
    expect(result.unmatchedCurrentCount).toBe(0);
    expect(result.views[0].pinnedTabIds).toEqual([1, 2]);
    expect(result.views[0].rootNodes.map((n) => n.tabId)).toEqual([3]);
  });

  it('同一親の子タブ間に開かれた新規タブ群をその親の子として元の順序で挿入する', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://parent.example/', title: 'P', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 1, url: 'https://child1.example/', title: 'C1', parentIndex: 0, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 2, url: 'https://child2.example/', title: 'C2', parentIndex: 0, viewId: 'Home', isExpanded: true, pinned: false },
    ];

    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 1, url: 'https://parent.example/', pinned: false, index: 0 },
      { tabId: 2, url: 'https://child1.example/', pinned: false, index: 1 },
      { tabId: 91, url: 'https://new1.example/', pinned: false, index: 2 },
      { tabId: 92, url: 'https://new2.example/', pinned: false, index: 3 },
      { tabId: 3, url: 'https://child2.example/', pinned: false, index: 4 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.views[0].rootNodes[0].tabId).toBe(1);
    expect(result.views[0].rootNodes[0].children.map((n) => n.tabId)).toEqual([2, 91, 92, 3]);
  });

  it('末尾に追加された新規タブは直前の子タブに吸い込まずビューのルート末尾に配置する', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://parent.example/', title: 'P', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 1, url: 'https://child.example/', title: 'C', parentIndex: 0, viewId: 'Home', isExpanded: true, pinned: false },
    ];

    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 1, url: 'https://parent.example/', pinned: false, index: 0 },
      { tabId: 2, url: 'https://child.example/', pinned: false, index: 1 },
      { tabId: 3, url: 'https://extra.example/', pinned: false, index: 2 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs);

    expect(result.views[0].rootNodes.map((n) => n.tabId)).toEqual([1, 3]);
    expect(result.views[0].rootNodes[0].children.map((n) => n.tabId)).toEqual([2]);
  });

  it('includeUnmatchedCurrentTabs=falseではスナップショットに無い現在タブをツリーに追加しない', () => {
    const snapshotTabs: SnapshotTabInput[] = [
      { index: 0, url: 'https://a.example/', title: 'A', parentIndex: null, viewId: 'Home', isExpanded: true, pinned: false },
      { index: 1, url: 'https://b.example/', title: 'B', parentIndex: null, viewId: 'Book', isExpanded: true, pinned: false },
    ];

    const currentTabs: CurrentChromeTabInput[] = [
      { tabId: 10, url: 'https://a.example/', pinned: false, index: 0 },
      { tabId: 99, url: 'chrome://newtab/', pinned: false, index: 1 },
      { tabId: 20, url: 'https://b.example/', pinned: false, index: 2 },
    ];

    const result = buildViewsFromSnapshotInPlace(baseViews, snapshotTabs, currentTabs, {
      includeUnmatchedCurrentTabs: false,
    });

    expect(result.views[0].rootNodes.map((n) => n.tabId)).toEqual([10]);
    expect(result.views[1].rootNodes.map((n) => n.tabId)).toEqual([20]);
  });
});
