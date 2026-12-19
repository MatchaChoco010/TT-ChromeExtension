/**
 * スナップショットの階層構造を現在開いているタブへURL+相対順序照合で適用する純粋ロジック
 */
import type { GroupInfo, TabNode, ViewState } from '@/types';

export interface SnapshotViewInput {
  id: string;
  name: string;
  color: string;
  icon?: string;
}

export interface SnapshotTabInput {
  index: number;
  url: string;
  title: string;
  parentIndex: number | null;
  viewId: string;
  isExpanded: boolean;
  pinned: boolean;
  windowIndex?: number;
  groupInfo?: GroupInfo;
}

export interface CurrentChromeTabInput {
  tabId: number;
  url: string;
  pinned: boolean;
  index: number;
}

export interface InPlaceApplyResult {
  views: ViewState[];
  matchedCount: number;
  unmatchedCurrentCount: number;
}

export interface InPlaceApplyOptions {
  /** スナップショットに含まれない現在タブをツリーに保持するか（デフォルト: true） */
  includeUnmatchedCurrentTabs?: boolean;
}

interface MatchPair {
  snapPos: number;
  curPos: number;
}

/**
 * Hunt-Szymanski法でURL完全一致の最長共通部分列（LCS）を求める
 */
function computeUrlLcs(snapUrls: string[], curUrls: string[]): MatchPair[] {
  const positionsInCur = new Map<string, number[]>();
  for (let j = 0; j < curUrls.length; j++) {
    const url = curUrls[j];
    const list = positionsInCur.get(url);
    if (list) {
      list.push(j);
    } else {
      positionsInCur.set(url, [j]);
    }
  }

  const tails: number[] = [];
  const tailNodeIndices: number[] = [];
  const nodes: Array<{ snapPos: number; curPos: number; prev: number }> = [];

  for (let i = 0; i < snapUrls.length; i++) {
    const curPositions = positionsInCur.get(snapUrls[i]);
    if (!curPositions) continue;

    for (let idx = curPositions.length - 1; idx >= 0; idx--) {
      const j = curPositions[idx];
      let lo = 0;
      let hi = tails.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (tails[mid] < j) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }

      const prev = lo > 0 ? tailNodeIndices[lo - 1] : -1;
      const nodeIdx = nodes.length;
      nodes.push({ snapPos: i, curPos: j, prev });

      if (lo === tails.length) {
        tails.push(j);
        tailNodeIndices.push(nodeIdx);
      } else {
        tails[lo] = j;
        tailNodeIndices[lo] = nodeIdx;
      }
    }
  }

  if (tailNodeIndices.length === 0) {
    return [];
  }

  const pairs: MatchPair[] = [];
  let current = tailNodeIndices[tailNodeIndices.length - 1];
  while (current !== -1) {
    const node = nodes[current];
    pairs.push({ snapPos: node.snapPos, curPos: node.curPos });
    current = node.prev;
  }
  pairs.reverse();
  return pairs;
}

function getOriginAndPathKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.protocol || !parsed.host) return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return null;
  }
}

function getOriginKey(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.protocol || !parsed.host) return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/**
 * 3段階マッチング:
 * 1. 相対順序を保つ完全URL一致（LCS）
 * 2. 位置が移動したタブの完全URL一致（相対位置が最も近いペアを選択）
 * 3. URL遷移したタブの一意な origin+pathname 一致（ピン留めタブは一意な origin 一致も許容）
 */
function matchTabLists(
  snapUrls: string[],
  curUrls: string[],
  allowOriginOnlyFallback: boolean
): { snapToCur: Map<number, number>; curToSnap: Map<number, number> } {
  const snapToCur = new Map<number, number>();
  const curToSnap = new Map<number, number>();

  const registerPair = (snapPos: number, curPos: number) => {
    snapToCur.set(snapPos, curPos);
    curToSnap.set(curPos, snapPos);
  };

  // 第1段階: LCS（完全URL一致・相対順序維持）
  const lcsPairs = computeUrlLcs(snapUrls, curUrls);
  for (const { snapPos, curPos } of lcsPairs) {
    registerPair(snapPos, curPos);
  }

  // 第2段階: 順序が変わったタブの完全URL一致
  const remainingCurByUrl = new Map<string, number[]>();
  for (let j = 0; j < curUrls.length; j++) {
    if (curToSnap.has(j)) continue;
    const url = curUrls[j];
    const list = remainingCurByUrl.get(url);
    if (list) {
      list.push(j);
    } else {
      remainingCurByUrl.set(url, [j]);
    }
  }

  const snapLen = Math.max(1, snapUrls.length);
  const curLen = Math.max(1, curUrls.length);

  for (let i = 0; i < snapUrls.length; i++) {
    if (snapToCur.has(i)) continue;
    const candidates = remainingCurByUrl.get(snapUrls[i]);
    if (!candidates || candidates.length === 0) continue;

    const relSnap = i / snapLen;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let k = 0; k < candidates.length; k++) {
      const dist = Math.abs(candidates[k] / curLen - relSnap);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = k;
      }
    }
    const chosenCur = candidates.splice(bestIdx, 1)[0];
    registerPair(i, chosenCur);
  }

  // 第3段階: 未マッチ同士の一意な origin+pathname 一致
  const matchByKey = (keyFn: (url: string) => string | null) => {
    const snapByKey = new Map<string, number[]>();
    const curByKey = new Map<string, number[]>();

    for (let i = 0; i < snapUrls.length; i++) {
      if (snapToCur.has(i)) continue;
      const key = keyFn(snapUrls[i]);
      if (!key) continue;
      const list = snapByKey.get(key);
      if (list) list.push(i);
      else snapByKey.set(key, [i]);
    }

    for (let j = 0; j < curUrls.length; j++) {
      if (curToSnap.has(j)) continue;
      const key = keyFn(curUrls[j]);
      if (!key) continue;
      const list = curByKey.get(key);
      if (list) list.push(j);
      else curByKey.set(key, [j]);
    }

    for (const [key, snapIndices] of snapByKey) {
      const curIndices = curByKey.get(key);
      if (snapIndices.length === 1 && curIndices && curIndices.length === 1) {
        registerPair(snapIndices[0], curIndices[0]);
      }
    }
  };

  matchByKey(getOriginAndPathKey);
  if (allowOriginOnlyFallback) {
    matchByKey(getOriginKey);
  }

  // 第4段階: URLが未保存(空文字)だった旧ノード限定で、前後のマッチ済みアンカーに挟まれた未マッチ現在タブと補完対応付けする
  const hasEmptySnapUrl = snapUrls.some((u, i) => u === '' && !snapToCur.has(i));
  if (hasEmptySnapUrl) {
    const anchors = Array.from(snapToCur.entries()).sort((a, b) => a[0] - b[0]);
    const intervals: Array<{ sStart: number; sEnd: number; cStart: number; cEnd: number }> = [];

    let prevS = -1;
    let prevC = -1;
    for (const [sPos, cPos] of anchors) {
      if (cPos > prevC) {
        intervals.push({ sStart: prevS + 1, sEnd: sPos, cStart: prevC + 1, cEnd: cPos });
        prevS = sPos;
        prevC = cPos;
      }
    }
    intervals.push({
      sStart: prevS + 1,
      sEnd: snapUrls.length,
      cStart: prevC + 1,
      cEnd: curUrls.length,
    });

    for (const { sStart, sEnd, cStart, cEnd } of intervals) {
      const emptySnapPositions: number[] = [];
      for (let i = sStart; i < sEnd; i++) {
        if (!snapToCur.has(i) && snapUrls[i] === '') {
          emptySnapPositions.push(i);
        }
      }
      if (emptySnapPositions.length === 0) continue;

      const availableCurPositions: number[] = [];
      for (let j = cStart; j < cEnd; j++) {
        if (!curToSnap.has(j)) {
          availableCurPositions.push(j);
        }
      }

      const count = Math.min(emptySnapPositions.length, availableCurPositions.length);
      for (let k = 0; k < count; k++) {
        registerPair(emptySnapPositions[k], availableCurPositions[k]);
      }
    }
  }

  return { snapToCur, curToSnap };
}

interface NodeLocation {
  viewIndex: number;
  parent: TabNode | null;
  node: TabNode;
}

/**
 * スナップショットの階層構造を現在のウィンドウ内タブへ適用し、ViewState配列を構築する
 */
export function buildViewsFromSnapshotInPlace(
  snapshotViews: SnapshotViewInput[],
  snapshotTabs: SnapshotTabInput[],
  currentTabs: CurrentChromeTabInput[],
  options: InPlaceApplyOptions = {}
): InPlaceApplyResult {
  const includeUnmatchedCurrentTabs = options.includeUnmatchedCurrentTabs ?? true;
  const orderedCurrentTabs = [...currentTabs].sort((a, b) => a.index - b.index);
  const currentPinned = orderedCurrentTabs.filter((t) => t.pinned);
  const currentNormal = orderedCurrentTabs.filter((t) => !t.pinned);

  const orderedSnapTabs = [...snapshotTabs].sort((a, b) => a.index - b.index);
  const snapPinned = orderedSnapTabs.filter((t) => t.pinned);
  const snapNormal = orderedSnapTabs.filter((t) => !t.pinned);

  // ビュー一覧をスナップショット定義順に構築（タブ参照があるビューも補完）
  const views: ViewState[] = [];
  const viewIdToIndex = new Map<string, number>();

  for (const v of snapshotViews) {
    if (!viewIdToIndex.has(v.id)) {
      viewIdToIndex.set(v.id, views.length);
      views.push({
        name: v.name,
        color: v.color,
        icon: v.icon,
        rootNodes: [],
        pinnedTabIds: [],
      });
    }
  }

  for (const t of orderedSnapTabs) {
    if (!viewIdToIndex.has(t.viewId)) {
      viewIdToIndex.set(t.viewId, views.length);
      views.push({
        name: t.viewId || 'View',
        color: '#3B82F6',
        rootNodes: [],
        pinnedTabIds: [],
      });
    }
  }

  if (views.length === 0) {
    views.push({
      name: 'Default',
      color: '#3B82F6',
      rootNodes: [],
      pinnedTabIds: [],
    });
  }

  // 1. ピン留めタブのマッチングと配置
  const pinnedMatch = matchTabLists(
    snapPinned.map((t) => t.url),
    currentPinned.map((t) => t.url),
    true
  );

  const pinnedViewByCurPos = new Map<number, number>();
  for (let i = 0; i < snapPinned.length; i++) {
    const curPos = pinnedMatch.snapToCur.get(i);
    if (curPos === undefined) continue;
    const viewIndex = viewIdToIndex.get(snapPinned[i].viewId) ?? 0;
    const tabId = currentPinned[curPos].tabId;
    views[viewIndex].pinnedTabIds.push(tabId);
    pinnedViewByCurPos.set(curPos, viewIndex);
  }

  // 未マッチの現在ピン留めタブを元の位置の近くに挿入
  let unmatchedPinnedCount = 0;
  for (let j = 0; j < currentPinned.length; j++) {
    if (pinnedMatch.curToSnap.has(j)) continue;
    unmatchedPinnedCount++;
    if (!includeUnmatchedCurrentTabs) continue;

    let targetViewIndex = 0;
    let prevTabId: number | null = null;
    for (let k = j - 1; k >= 0; k--) {
      const vIdx = pinnedViewByCurPos.get(k);
      if (vIdx !== undefined) {
        targetViewIndex = vIdx;
        prevTabId = currentPinned[k].tabId;
        break;
      }
    }

    const pinnedList = views[targetViewIndex].pinnedTabIds;
    const tabId = currentPinned[j].tabId;
    if (prevTabId !== null) {
      const insertAt = pinnedList.indexOf(prevTabId);
      if (insertAt !== -1) {
        pinnedList.splice(insertAt + 1, 0, tabId);
      } else {
        pinnedList.push(tabId);
      }
    } else {
      pinnedList.unshift(tabId);
    }
    pinnedViewByCurPos.set(j, targetViewIndex);
  }

  // 2. 通常タブのマッチング
  const normalMatch = matchTabLists(
    snapNormal.map((t) => t.url),
    currentNormal.map((t) => t.url),
    false
  );

  const snapIndexToTab = new Map<number, SnapshotTabInput>();
  const snapIndexToMatchedNode = new Map<number, TabNode>();
  const snapIndexToViewIndex = new Map<number, number>();
  const curPosToNodeLocation = new Map<number, NodeLocation>();

  const snapIndexToPos = new Map<number, number>();
  for (let i = 0; i < snapNormal.length; i++) {
    const snapTab = snapNormal[i];
    snapIndexToTab.set(snapTab.index, snapTab);
    snapIndexToPos.set(snapTab.index, i);
    snapIndexToViewIndex.set(snapTab.index, viewIdToIndex.get(snapTab.viewId) ?? 0);
  }

  // index昇順（前順走査順）で構築し、親が閉じられていた場合でも元の並び順を保って生存祖先へ繰り上げる
  const buildingSet = new Set<number>();
  const ensureNodeBuilt = (snapPos: number): TabNode | null => {
    const snapTab = snapNormal[snapPos];
    const existing = snapIndexToMatchedNode.get(snapTab.index);
    if (existing) return existing;

    const curPos = normalMatch.snapToCur.get(snapPos);
    if (curPos === undefined) return null;
    if (buildingSet.has(snapTab.index)) return null;
    buildingSet.add(snapTab.index);

    const viewIndex = viewIdToIndex.get(snapTab.viewId) ?? 0;

    let ancestorIndex = snapTab.parentIndex;
    let parentNode: TabNode | null = null;
    const visited = new Set<number>();
    while (ancestorIndex !== null && !visited.has(ancestorIndex)) {
      visited.add(ancestorIndex);
      const ancestorPos = snapIndexToPos.get(ancestorIndex);
      if (ancestorPos !== undefined && snapIndexToViewIndex.get(ancestorIndex) === viewIndex) {
        const builtAncestor = ensureNodeBuilt(ancestorPos);
        if (builtAncestor) {
          parentNode = builtAncestor;
          break;
        }
      }
      const ancestorTab = snapIndexToTab.get(ancestorIndex);
      ancestorIndex = ancestorTab ? ancestorTab.parentIndex : null;
    }

    const node: TabNode = {
      tabId: currentNormal[curPos].tabId,
      isExpanded: snapTab.isExpanded,
      ...(snapTab.groupInfo ? { groupInfo: { ...snapTab.groupInfo } } : {}),
      children: [],
    };
    snapIndexToMatchedNode.set(snapTab.index, node);

    if (parentNode) {
      parentNode.children.push(node);
    } else {
      views[viewIndex].rootNodes.push(node);
    }

    curPosToNodeLocation.set(curPos, { viewIndex, parent: parentNode, node });
    buildingSet.delete(snapTab.index);
    return node;
  };

  for (let snapPos = 0; snapPos < snapNormal.length; snapPos++) {
    ensureNodeBuilt(snapPos);
  }

  // 3. 未マッチの現在通常タブ（スナップショット後に開いた新規タブ等）を元の相対位置付近へ挿入
  let unmatchedNormalCount = 0;
  const lastInsertedAfterGroup = new Map<TabNode, TabNode>();
  let j = 0;
  while (j < currentNormal.length) {
    if (normalMatch.curToSnap.has(j)) {
      j++;
      continue;
    }

    // 連続する未マッチ区間 [runStart, runEnd) をまとめて順序通りに配置する
    const runStart = j;
    while (j < currentNormal.length && !normalMatch.curToSnap.has(j)) {
      j++;
    }
    const runEnd = j;
    unmatchedNormalCount += runEnd - runStart;
    if (!includeUnmatchedCurrentTabs) continue;

    const prevLoc = runStart > 0 ? curPosToNodeLocation.get(runStart - 1) : undefined;
    const nextLoc = runEnd < currentNormal.length ? curPosToNodeLocation.get(runEnd) : undefined;

    const newNodes: TabNode[] = [];
    for (let k = runStart; k < runEnd; k++) {
      newNodes.push({
        tabId: currentNormal[k].tabId,
        isExpanded: true,
        children: [],
      });
    }

    const findParentContainer = (viewIndex: number, targetNode: TabNode): { list: TabNode[]; index: number } | null => {
      const search = (list: TabNode[]): { list: TabNode[]; index: number } | null => {
        const idx = list.indexOf(targetNode);
        if (idx !== -1) return { list, index: idx };
        for (const item of list) {
          const found = search(item.children);
          if (found) return found;
        }
        return null;
      };
      return search(views[viewIndex].rootNodes);
    };

    const insertAfterGroupNode = (viewIndex: number, groupNode: TabNode): boolean => {
      const anchor = lastInsertedAfterGroup.get(groupNode) ?? groupNode;
      const anchorContainer = findParentContainer(viewIndex, anchor);
      if (anchorContainer) {
        anchorContainer.list.splice(anchorContainer.index + 1, 0, ...newNodes);
        lastInsertedAfterGroup.set(groupNode, newNodes[newNodes.length - 1]);
        return true;
      }
      return false;
    };

    const insertAfterGroupOrParent = (loc: NodeLocation): boolean => {
      if (loc.parent?.groupInfo) {
        return insertAfterGroupNode(loc.viewIndex, loc.parent);
      }
      return false;
    };

    if (prevLoc && nextLoc && nextLoc.parent === prevLoc.node) {
      if (prevLoc.node.groupInfo) {
        // グループノードとその子の間に挟まった未マッチタブはグループ内に吸い込まず直後に配置
        if (!insertAfterGroupNode(prevLoc.viewIndex, prevLoc.node)) {
          views[prevLoc.viewIndex].rootNodes.push(...newNodes);
        }
      } else {
        // 直前のノードの最初の子（nextLocの直前）として挿入
        const targetList = prevLoc.node.children;
        const nextIdx = targetList.indexOf(nextLoc.node);
        const insertAt = nextIdx !== -1 ? nextIdx : 0;
        targetList.splice(insertAt, 0, ...newNodes);
      }
    } else if (prevLoc && nextLoc && prevLoc.viewIndex === nextLoc.viewIndex && prevLoc.parent === nextLoc.parent) {
      if (!insertAfterGroupOrParent(prevLoc)) {
        // 同一親・同一ビュー内の兄弟の間（nextLocの直前）に挿入
        const targetList = nextLoc.parent ? nextLoc.parent.children : views[nextLoc.viewIndex].rootNodes;
        const nextIdx = targetList.indexOf(nextLoc.node);
        if (nextIdx !== -1) {
          targetList.splice(nextIdx, 0, ...newNodes);
        } else {
          targetList.push(...newNodes);
        }
      }
    } else if (prevLoc && nextLoc) {
      if (!insertAfterGroupOrParent(prevLoc)) {
        // 異なる親・ビュー境界に挟まれている場合は直前ノードの直後の兄弟として挿入
        const targetList = prevLoc.parent ? prevLoc.parent.children : views[prevLoc.viewIndex].rootNodes;
        const prevIdx = targetList.indexOf(prevLoc.node);
        if (prevIdx !== -1) {
          targetList.splice(prevIdx + 1, 0, ...newNodes);
        } else {
          targetList.push(...newNodes);
        }
      }
    } else if (prevLoc) {
      // 末尾に追加された新規タブは直前の子タブに吸い込まず、該当ビューのルート末尾に配置
      views[prevLoc.viewIndex].rootNodes.push(...newNodes);
    } else if (nextLoc) {
      // 先頭より前に追加された新規タブは該当ビューのルート先頭に配置
      views[nextLoc.viewIndex].rootNodes.unshift(...newNodes);
    } else {
      views[0].rootNodes.push(...newNodes);
    }
  }

  return {
    views,
    matchedCount: pinnedMatch.snapToCur.size + normalMatch.snapToCur.size,
    unmatchedCurrentCount: unmatchedPinnedCount + unmatchedNormalCount,
  };
}
