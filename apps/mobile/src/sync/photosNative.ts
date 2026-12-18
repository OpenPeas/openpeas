// Album used by the app's own photo picker page (iOS ios/CouchShip/PPPhotos.m, PhotoKit). Android has none: it keeps using the system photo picker.
import { NativeModules, Platform } from 'react-native';
import type { Picked } from './upload.ts';

export type PhotoStatus = 'authorized' | 'limited' | 'denied' | 'notDetermined';
export type PhotoItem = { id: string; uri: string; w: number; h: number; video: boolean; duration: number };

type Native = {
  status(): Promise<PhotoStatus>;
  request(): Promise<PhotoStatus>;
  manageLimited(): Promise<boolean>;
  page(offset: number, count: number, side: number, fresh: boolean): Promise<{ total: number; items: PhotoItem[] }>;
  preview(id: string, side: number): Promise<string>;
  pick(id: string, maxSide: number): Promise<Picked>;
};

const n = (Platform.OS === 'ios' ? NativeModules.PPPhotos : undefined) as Native | undefined;

/** This device can use the app's own photo picker page (iOS, and this app version includes the native part) */
export const hasOwnPicker = !!n;

/** Before sending, a photo's long side is compressed to this many pixels (same as the old system album path) */
export const PHOTO_MAX_SIDE = 2000;

export const photos = {
  status: () => n!.status(),
  request: () => n!.request(),
  manageLimited: () => n!.manageLimited(),
  page: (offset: number, count: number, side: number, fresh = false) => n!.page(offset, count, side, fresh),
  preview: (id: string, side: number) => n!.preview(id, side),
  pick: (id: string) => n!.pick(id, PHOTO_MAX_SIDE),
};
