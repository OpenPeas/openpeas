// The native step of video compression (used by src/sync/video.ts): iOS ios/CouchShip/PPVideo.m (AVAssetExportSession),
// Android android/.../video/VideoModule.kt (Media3 Transformer). Both sides use the same name PPVideo and return { path, size, durationS } or null (no compression needed).
import { NativeModules } from 'react-native';
import type { Compressor } from './video.ts';

type Native = { compress?: (path: string, shortSide: number) => Promise<{ path: string; size: number; durationS?: number } | null> };

export const compressVideo: Compressor = async (path) => {
  const n = NativeModules.PPVideo as Native | undefined;
  if (!n?.compress) throw new Error('no native module');
  return n.compress(path, 720);
};
