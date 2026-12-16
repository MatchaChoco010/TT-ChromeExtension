/**
 * Service Worker全体で共有するサービスのインスタンス
 */
import { TreeStateManager } from '@/services/TreeStateManager';
import { UnreadTracker } from '@/services/UnreadTracker';
import { TitlePersistenceService } from '@/services/TitlePersistenceService';
import { FaviconPersistenceService } from '@/services/FaviconPersistenceService';
import { TabUrlPersistenceService } from '@/services/TabUrlPersistenceService';
import { SnapshotManager } from '@/services/SnapshotManager';
import { StorageService } from '@/storage/StorageService';
import { downloadService } from '@/storage/DownloadService';

export const storageService = new StorageService();
export const treeStateManager = new TreeStateManager(storageService);
export const unreadTracker = new UnreadTracker(storageService);
export const titlePersistence = new TitlePersistenceService(storageService);
export const faviconPersistence = new FaviconPersistenceService(storageService);
export const tabUrlPersistence = new TabUrlPersistenceService(storageService);
export const snapshotManager = new SnapshotManager(downloadService, storageService);
