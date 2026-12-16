import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { TabUrlPersistenceService } from './TabUrlPersistenceService';
import type { IStorageService, StorageSchema } from '@/types';
import { createMockTab } from '@/test/chrome-mock';

function createMockStorageService(): IStorageService & {
  mockData: Record<string, unknown>;
} {
  const mockData: Record<string, unknown> = {};
  return {
    mockData,
    get: vi.fn().mockImplementation(async (key: keyof StorageSchema) => {
      return mockData[key] ?? null;
    }),
    set: vi.fn().mockImplementation(async (key: keyof StorageSchema, value: StorageSchema[keyof StorageSchema]) => {
      mockData[key] = value;
    }),
    remove: vi.fn().mockImplementation(async (key: string) => {
      delete mockData[key];
    }),
    onChange: vi.fn(() => () => {}),
  };
}

describe('TabUrlPersistenceService', () => {
  let service: TabUrlPersistenceService;
  let mockStorage: ReturnType<typeof createMockStorageService>;

  beforeEach(() => {
    vi.useFakeTimers();
    mockStorage = createMockStorageService();
    service = new TabUrlPersistenceService(mockStorage);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('タブURLをデバウンスして永続化し、同一URLの再保存はスキップする', async () => {
    service.saveUrl(1, 'https://example.com/a');
    service.saveUrl(1, 'https://example.com/a');
    await vi.runAllTimersAsync();

    expect(mockStorage.set).toHaveBeenCalledTimes(1);
    expect(mockStorage.set).toHaveBeenCalledWith('tab_urls', { 1: 'https://example.com/a' });

    service.saveUrl(1, 'https://example.com/a');
    await vi.runAllTimersAsync();
    expect(mockStorage.set).toHaveBeenCalledTimes(1);
  });

  it('replaceTabIdで旧tabIdのURLを新tabIdへ引き継ぐ', async () => {
    service.saveUrl(10, 'https://example.com/replaced');
    await vi.runAllTimersAsync();

    service.replaceTabId(10, 20);
    await vi.runAllTimersAsync();

    expect(service.getUrl(10)).toBeUndefined();
    expect(service.getUrl(20)).toBe('https://example.com/replaced');
  });

  it('syncFromChromeTabsで現在開いているタブのみに同期して不要エントリを削除する', async () => {
    service.saveUrl(1, 'https://old.example/');
    service.saveUrl(2, 'https://stale.example/');
    await vi.runAllTimersAsync();

    await service.syncFromChromeTabs([
      createMockTab({ id: 10, url: 'https://active.example/', index: 0 }),
      createMockTab({ id: 11, url: undefined, pendingUrl: 'https://pending.example/', index: 1, discarded: true }),
    ]);

    expect(service.getAllUrls()).toEqual({
      10: 'https://active.example/',
      11: 'https://pending.example/',
    });
    expect(mockStorage.set).toHaveBeenLastCalledWith('tab_urls', {
      10: 'https://active.example/',
      11: 'https://pending.example/',
    });
  });
});
