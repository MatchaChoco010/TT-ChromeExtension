/**
 * タブURLごとのファビコンをメモリキャッシュ＋デバウンス保存で永続化するサービス
 * 同一値書き込みのスキップ、巨大なdata URIの除外、不要エントリのクリーンアップによりストレージ肥大化を防ぐ
 */
import type { IStorageService, TabFaviconsMap } from '@/types';
import { STORAGE_KEYS } from '@/storage/StorageService';

const MAX_DATA_URI_LENGTH = 32768;

export class FaviconPersistenceService {
  private favicons: TabFaviconsMap = {};
  private saveTimeoutId: ReturnType<typeof setTimeout> | null = null;
  private readonly DEBOUNCE_MS = 1000;

  constructor(private storageService: IStorageService) {}

  saveFavicon(url: string, favIconUrl: string): void {
    if (!url || !favIconUrl) {
      return;
    }
    if (favIconUrl.startsWith('data:') && favIconUrl.length > MAX_DATA_URI_LENGTH) {
      return;
    }
    if (this.favicons[url] === favIconUrl) {
      return;
    }
    this.favicons[url] = favIconUrl;
    this.debouncedSave();
  }

  getFavicon(url: string): string | undefined {
    return this.favicons[url];
  }

  getAllFavicons(): TabFaviconsMap {
    return { ...this.favicons };
  }

  /**
   * 現在開いているタブのURL集合に含まれないファビコンエントリを削除して即時永続化する
   */
  async cleanup(activeUrls: Iterable<string>): Promise<number> {
    const activeUrlSet = new Set(activeUrls);
    let removedCount = 0;

    for (const url of Object.keys(this.favicons)) {
      const value = this.favicons[url];
      const isOversizedDataUri =
        typeof value === 'string' && value.startsWith('data:') && value.length > MAX_DATA_URI_LENGTH;

      if (!activeUrlSet.has(url) || isOversizedDataUri) {
        delete this.favicons[url];
        removedCount++;
      }
    }

    if (removedCount > 0) {
      if (this.saveTimeoutId !== null) {
        clearTimeout(this.saveTimeoutId);
        this.saveTimeoutId = null;
      }
      await this.saveToStorage();
    }

    return removedCount;
  }

  async loadFromStorage(): Promise<void> {
    const stored = await this.storageService.get(STORAGE_KEYS.TAB_FAVICONS);
    if (stored && typeof stored === 'object') {
      this.favicons = { ...stored };
    }
  }

  private debouncedSave(): void {
    if (this.saveTimeoutId !== null) {
      clearTimeout(this.saveTimeoutId);
    }

    this.saveTimeoutId = setTimeout(() => {
      this.saveTimeoutId = null;
      void this.saveToStorage();
    }, this.DEBOUNCE_MS);
  }

  private async saveToStorage(): Promise<void> {
    try {
      await this.storageService.set(STORAGE_KEYS.TAB_FAVICONS, { ...this.favicons });
    } catch (error) {
      console.error('[FaviconPersistenceService] Failed to save favicons:', error);
    }
  }
}
